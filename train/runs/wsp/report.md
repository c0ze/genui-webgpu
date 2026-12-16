# Qwen3-1.7B weight edits and quantization recovery

## Benchmark status

Colab GPU allocation failed. No new 102-prompt result is available. The held-out file stayed closed. The three populated rows below are the historical results from [the original score table](../colab/score.md). An empty result means unmeasured. No candidate is recommended for deployment.

| 1.7B model | layout | style | primary | secondary | badge | image | date | sort_by | sort_desc | group_by | cols J | col 1 | all 10 | valid |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Base bf16 | 75 | 50 | 69 | 32 | 48 | 99 | 88 | 68 | 72 | 74 | 0.79 | 73 | 2 | 102/102 |
| WSP bf16 | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| WSP q4 | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| LoRA bf16 | 86 | 81 | 90 | 77 | 75 | 99 | 96 | 80 | 77 | 97 | 0.87 | 94 | 26 | 102/102 |
| Shipped LoRA q4 | 75 | 72 | 89 | 58 | 75 | 98 | 95 | 81 | 75 | 94 | 0.84 | 91 | 17 | 102/102 |
| LoRA + recovery q4 | — | — | — | — | — | — | — | — | — | — | — | — | — | — |

The original harness compares greedy XGrammar outputs after tidy with Claude Opus labels. The percentage for all 10 excludes columns, title and reason. Column Jaccard is a fraction. The original dequantizer reconstructs fp16 weights and vm_eval loads them in bf16. These are CUDA results, with no browser measurement here.

## Training-only pilots

The CPU diagnostics used the same Qwen3-1.7B checkpoint and the existing 1.7B adapter for the recovery experiment only. Python 3.12, torch 2.15.0+cpu, transformers 5.24.1 and peft 0.22.0. The 1,537 SFT records were partitioned by seed with RNG 20261217 into 1,452 fit and 85 dev prompts. All variants of each dataset stayed together. The historical adapter saw both partitions in its original training. The development measurements are exploratory, with one run and small, deliberately limited samples.

### Q4 recovery

[Layer measurements](pilot.json) use four fit examples for calibration and four different fit examples for testing. For blocks 0, 14 and 27 the diagnostic captured the inputs to each of four fused projections in a forward pass through the fp16-merged model promoted to fp32. The error ratio is the squared norm of the output perturbation divided by the squared norm of the original linear output on the test activations. Each projection gets equal weight in the mean.

| Method | Mean error ratio | Median | Projections improved over stock |
|---|---:|---:|---:|
| Stock max-abs | 0.007734 | 0.006191 | — |
| Weighted scale search | 0.005326 | 0.004613 | 12/12 |
| Scale search plus Hessian compensation | 0.001487 | 0.001144 | 12/12 |

The highest-energy input channel carried between 34.5 and 1,494.5 times the average channel energy, depending on the projection. Max-abs quantization chooses one scale per 32 weights without considering how often or how strongly the model uses each channel. Layer 27's down projection had the largest imbalance. Its error ratio fell from 0.01226 through 0.00635 to 0.00066. These measurements support uneven sensitivity to rounding. They cannot assign the historical secondary-slot loss to any particular head, channel or layer.

Scale search tries 11 multipliers from 0.75 through 1.05 of the max-abs scale, minimizing squared weight error weighted by the diagonal of XᵀX. The second variant uses the upper Cholesky factor of the inverse of XᵀX with 1% mean-diagonal damping. It propagates the error of each rounded column to remaining columns, with 128-column blocks. Both retain signed levels −7 through 7 stored with offset 7, fp16 scales, uint32 packing and groups of 32. The embedding stays on the stock path. There are no new runtime tensors.

On all 12 pilot matrices, stock weights and scales matched q4f16.py exactly. All three methods unpacked exactly through q4_dequant.dequant. The same checks passed on a deterministic random matrix with a zero group. Projection errors share the same four test prompts and correlated layers. A reduction in these errors does not establish a gain in generated answers.

### Base-model edit

At each of ten slot boundaries, the probe reads the final RMS-normalized hidden vector after the gold prefix. It compares logits for the possible first tokens derived from the input's field kinds. Shared prefixes collapse to one token. The system and user messages, template with thinking off, and actual decoding schema are unchanged. This diagnostic has no grammar decoding. No gradient computation, optimization loop or adapter is involved.

In 64 fitting prompts, the base favoured paper over the first token of editorial 11 times, timeline over list 6 times, table over list 6 times and descending over ascending 8 times. The primary errors were diffuse. These are readout errors under teacher forcing. The probe did not find a specific attention head responsible for them.

For each contested position, the target and highest competing token receive opposite logit corrections equal to half the deficit to a four-logit margin, clipped between 0 and 6. Only rows involved in at least four nonzero corrections enter the CPU pilot. The activation matrix is divided channelwise by RMS with a median floor. For this normalized matrix Z and desired corrections R, the edit solves (ZᵀZ + λI)D = ZᵀR once per ridge strength. It converts D back to the original coordinates and limits each row update to 16% of that row's original norm. The model ties its embedding and readout, so each modified scalar is counted once. The pilot uses fp32 CPU arithmetic.

The grid uses ridge strengths of 0.01, 0.1 and 1 times the mean Gram diagonal and gains of 1, 2, 3 and 4. It selects the gain for each strength with cached activations and then recomputes the full forward pass for all three shortlisted edits. Selection minimizes mean negative log probability among candidate first tokens. These validation measurements reuse the same 20 development examples for selection and carry selection bias.

[Edit measurements and verbatim sanity answers](edit-pilot.json) show a small effect. All three shortlisted edits got 150 of 200 first-token choices right, compared with 148 for the base. The selected ridge multiplier was 1 with gain 3. Its candidate-token negative log probability fell from 3.409 to 3.121 nats. Style rose from 14 to 15 correct and grouping from 8 to 9. Layout stayed at 17, primary at 13, secondary at 14 and badge at 9. Two additional correct decisions are too few to support a general improvement claim.

Exactly 38,912 of 1,720,574,976 unique parameters changed (0.002262%). The 19 rows of width 2,048 targeted layout tokens (list, table, cards, timeline), style prefixes (work, editor, paper, terminal), boolean tokens with leading spaces, none, and field prefixes (c, info, author, region, created, album, quarter, weekly). No attention or MLP matrix was changed for WSP. This count is specific to the fp32 CPU pilot. Rounding and the larger fitting set would change it for the planned bf16 run.

The four greedy non-GenUI answers were identical before and after. They named Tokyo, calculated 42, translated “good morning” to “Buenos días” and gave a coherent but incomplete explanation involving chlorophyll. This limited check cannot establish broad language retention.

### Full CPU recovery bundle

The [packing run](pilot-pack.json) applied scale search plus compensation to all 112 fused projections using 16 fit prompts. It preserves the tied embedding and normalization weights. The [shipped-versus-recovered comparison](changes.json) counts differences across all packed tensors and both dequantized checkpoints.

| Unit | Changed | Total | Changed % |
|---|---:|---:|---:|
| Int4 codes | 416,540,115 | 1,720,451,072 | 24.21 |
| fp16 group scales | 40,962,853 | 53,764,096 | 76.19 |
| fp16 normalization values | 0 | 123,904 | 0 |
| Unique reconstructed parameters | 1,177,804,803 | 1,720,574,976 | 68.45 |

The scale is shared by 32 weights, so a scalar can change even when its four-bit code stays fixed. These counts compare against the original shipped shards. Against the fp16 merge, 1,402,706,709 projection values changed in the recovery conversion.

The archive `mlc-1.7b-pilot.tar.part00` through `part09` is local and git-ignored. The 30 shards total 968,001,536 bytes. Both the directory and joined tar passed the official tensor-cache.json check for all 339 records including names, dtypes, shapes, offsets and lengths. Only shard MD5 values differ in the manifest, and each matches its shard. q4_dequant.py loaded 311 state entries. The saved fp16 checkpoint was finite and matched the stock checkpoint's shapes and dtypes. WebLLM execution remains untested. Keep this bundle separate from the shipped model.

### Matched decision check

[Retention probe](retention.json) on the same 20 SFT development examples, with 10 teacher-forced first-token choices each. The LoRA had seen all of these examples during its original training. None of these 20 went into the calibration matrices. The three checkpoints were evaluated on CPU with fp32 arithmetic after fp16 merge or dequantization.

| Model | Match reference | Match merged LoRA | Mean candidate NLL, nats |
|---|---:|---:|---:|
| Merged LoRA | 192/200 | 200/200 | 0.0904 |
| Shipped q4 | 191/200 | 190/200 | 0.1520 |
| Recovered q4 pilot | 194/200 | 196/200 | 0.0955 |

Relative to the shipped model, the pilot agreed with the merged model on six more choices. Badge regained two, and layout, sort field, sort direction and grouping regained one each. Secondary remained at 17/20 against the merged model. Both q4 variants matched the reference on 19/20 secondary decisions. Layout and style agreement with the reference also stayed equal. These results support better retention in this small sample. They do not demonstrate recovery of the historical held-out layout, style or secondary losses.

## Reproduction and remaining work

[Commands](../../wsp/README.md) cover both the CPU checks and the separate Colab pipeline. The planned GPU run uses all 1,452 fit prompts for the edit, minimum 24 corrections per token row, 128 fit prompts for quantization and all 85 dev prompts for selection. The development job has no benchmark file. It freezes the selected settings before the final upload. The final job uses the original evaluator and the local comparison imports the original scorer only after all three outputs exist. The paired bootstrap resamples sources to keep variants together and would cover source sampling only. This follows evaluation-design P4 and statistics-for-evals P3–4. The 0.6B extension was not attempted.

On 2026-12-17 JST the Colab backend returned HTTP 503 for all 27 GPU assignments (nine per L4, G4 and A100). Both CLI 0.8.0 and an isolated 0.8.1 were tried, including a retry after ten minutes. The cleanup trap ran `colab stop -s genui-wsp`. The server then reported zero active assignments and zero usage per hour. The Colab development and benchmark jobs therefore remain unverified. The CPU pilot does not substitute for the requested bf16 and q4 generation benchmark.

[SHA-256 checksums](pilot.sha256) cover all ten local parts. The SFT input SHA-256 was `9757cbc78e5a7162b65ac106324abef0cdf17b6460d36641a6b144043e60e1c8` and the supplied adapter zip SHA-256 was `0389c6b4ea2d016d1265e5de2c320b837fc76b48e5a3be10e6f9b01fd72712ca`.
