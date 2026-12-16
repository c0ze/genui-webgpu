#!/usr/bin/env bash
# Hold the VM for interactive development. EOF, interrupt or "exit" releases it.
set -eu
name=genui-wsp
trap 'colab stop -s "$name" || colab stop -s "$name"' EXIT
for gpu in L4 G4 A100; do
    if colab new -s "$name" --gpu "$gpu"; then
        while read -r line && [[ $line != exit ]]; do :; done
        exit 0
    fi
done
exit 1
