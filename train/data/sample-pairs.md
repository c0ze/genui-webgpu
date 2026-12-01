### 1. train departures (`train-7000229-0`; noise 2, keys kebab, response)

```
4 rows. Fields:
- train: short text, unique per row, e.g. "Express 746"
- destination: short text, unique per row, e.g. "Busan"
- departure: short text, unique per row, e.g. "07:18"
- platform: number, category, e.g. "1"
- delay: number, unique per row, e.g. "14"
- line: short text, category, e.g. "Chuo"
- external_ref: short text, unique per row, e.g. "EXT-40443"
- meta.source: short text, category, e.g. "csv"
- meta.region: short text, category, e.g. "jp"
The viewer asks: just departure and delay
```

→ **list**, terminal, “Train Departures”: primary `train`, secondary `none`, badge `none`, image `none`, date `none`, columns `train, departure, delay`, sort `departure`, group `none`. _Viewer wants just departure and delay; transit data_

### 2. earthquakes (`train-7000970-0`; dropped 1, noise 5, keys cryptic, html, loose)

```
12 rows. Fields:
- col3: short text, unique per row, e.g. "13 km S of Tokyo"
- col6: number, varies, e.g. "4.1"
- col5: number, unique per row, e.g. "2.2"
- col4: date, unique per row, e.g. "2025-08-05T00:00:47Z"
- col1: short text, category, e.g. "yellow"
- col2: link, unique per row, e.g. "https://api.example.com/events/5730"
- href: link, unique per row, e.g. "https://api.example.com/items/4423"
- version: number, varies, e.g. "15"
- revision: number, varies, e.g. "4"
- is_deleted: boolean, category, e.g. "false"
Rows are dated events: timeline fits if order in time matters. Field names are codes: judge each field by its example value.
The viewer asks: oldest first
```

→ **timeline**, terminal, “Seismic Events”: primary `col3`, secondary `none`, badge `col1`, image `none`, date `col4`, columns `col3, col6, col5, col4, col1`, sort `col4`, group `none`. _Earthquake-like events on a timeline; oldest first as requested_

### 3. podcast episodes (`train-7000058-0`; keys same, gaps, csv)

```
16 rows. Fields:
- episode: number, unique per row, e.g. "27"
- title: short text, varies, 4 empty, e.g. "Small signals, with Ivan Tanaka"
- duration_min: number, varies, 3 empty, e.g. "122"
- show_notes: long text, varies, 3 empty, e.g. "This week we talk about The pale circuit follows"
- downloads: number, varies, 4 empty, e.g. "127855"
- released: date, varies, 3 empty, e.g. "2022-10-02"
There is a long text field: use cards, with it as secondary. Rows are dated events: timeline fits if order in time matters.
The viewer asks: make it elegant, like a book
```

→ **cards**, editorial, “Podcast Episodes”: primary `title`, secondary `show_notes`, badge `none`, image `none`, date `released`, columns `title, episode, released, duration_min, downloads, show_notes`, sort `released` desc, group `none`. _Viewer wants elegant book style; editorial cards with notes_

### 4. calendar events (`train-7000470-0`; noise 1, keys same, gaps, ndjson)

```
6 rows. Fields:
- summary: short text, unique per row, e.g. "Review valley"
- start: date, unique per row, e.g. "2026-07-21T05:35:48Z"
- end: date, unique per row, e.g. "2026-02-07T00:40:23Z"
- location: short text, unique per row, e.g. "Krakow"
- calendar: short text, category, 1 empty, e.g. "work"
- all_day: boolean, category, 1 empty, e.g. "false"
- updated_at: date, unique per row, e.g. "2025-01-28T10:21:05Z"
Rows are dated events: timeline fits if order in time matters.
The viewer asks: soonest on top
```

→ **timeline**, paper, “Calendar Events”: primary `summary`, secondary `location`, badge `calendar`, image `none`, date `start`, columns `summary, start, end, location, calendar, all_day`, sort `start`, group `none`. _Soonest on top means ascending start date_

### 5. todos (`train-7000197-1`; dropped 1, noise 1, keys pascal, html, gaps, csv)

```
11 rows. Fields:
- Id: number, unique per row, e.g. "104"
- Done: boolean, category, e.g. "false"
- Priority: short text, category, 1 empty, e.g. "low"
- Due: date, unique per row, e.g. "2027-08-23"
- Assignee: short text, varies, e.g. "Mateo"
- Project: short text, category, e.g. "office move"
- version: number, varies, e.g. "16"
Rows are dated events: timeline fits if order in time matters.
The viewer asks: terminal look please
```

→ **timeline**, terminal, “Project Tasks”: primary `Project`, secondary `Assignee`, badge `Priority`, image `none`, date `Due`, columns `Project, Assignee, Priority, Due, Done`, sort `Due`, group `none`. _Terminal style requested, dated tasks on timeline_

### 6. dns records (`train-7000861-0`; keys same, html, response)

```
10 rows. Fields:
- name: short text, category, e.g. "www.example.tr"
- type: short text, category, e.g. "CNAME"
- value: short text, category, e.g. "ghs.googlehosted.com"
- ttl: number, category, e.g. "300"
- proxied: boolean, category, e.g. "true"
```

→ **table**, terminal, “DNS Records”: primary `name`, secondary `value`, badge `type`, image `none`, date `none`, columns `name, type, value, ttl, proxied`, sort `none`, group `none`. _DNS infrastructure data, terminal style_

### 7. server metrics (`train-7000728-0`; dropped 1, noise 3, keys same, nested under details, array)

```
9 rows. Fields:
- host: short text, unique per row, e.g. "db-22"
- details.cpu_pct: number, unique per row, e.g. "71"
- mem_pct: number, varies, e.g. "17"
- disk_pct: number, unique per row, e.g. "92"
- load_avg: number, unique per row, e.g. "15.99"
- healthy: boolean, category, e.g. "true"
- revision: number, varies, e.g. "7"
- updated_at: date, unique per row, e.g. "2026-04-17T22:33:22Z"
- tags: short text, varies, 2 empty, e.g. "island, tower"
Rows are dated events: timeline fits if order in time matters.
```

→ **table**, terminal, “Host Health Metrics”: primary `host`, secondary `tags`, badge `healthy`, image `none`, date `none`, columns `host, details.cpu_pct, mem_pct, disk_pct, load_avg, healthy`, sort `load_avg` desc, group `none`. _Infrastructure metrics compared row by row in a table_

### 8. stock quotes (`train-7000819-0`; noise 1, keys camel, array)

```
20 rows. Fields:
- date: date, unique per row, e.g. "2026-01-01"
- open: number, unique per row, e.g. "102.23"
- high: number, unique per row, e.g. "111.44"
- low: number, unique per row, e.g. "88.28"
- close: number, varies, e.g. "105.25"
- volume: number, unique per row, e.g. "3279794"
- href: link, unique per row, e.g. "https://api.example.com/items/1897"
Rows are dated events: timeline fits if order in time matters.
The viewer asks: sort by volume
```

→ **table**, terminal, “Stock Price History”: primary `date`, secondary `none`, badge `none`, image `none`, date `date`, columns `date, open, high, low, close, volume`, sort `volume` desc, group `none`. _Numeric price data sorted by volume per viewer request_

### 9. chemical elements (`train-7001112-0`; noise 1, keys cryptic, gaps, array)

```
18 rows. Fields:
- col4: number, unique per row, e.g. "1"
- col1: short text, varies, e.g. "O"
- col7: short text, varies, 4 empty, e.g. "Oxygen"
- col3: number, varies, 4 empty, e.g. "69.642"
- col2: short text, category, 1 empty, e.g. "s"
- col5: short text, category, 3 empty, e.g. "solid"
- col6: number, varies, 2 empty, e.g. "1845"
- tenant_id: number, varies, e.g. "3"
Field names are codes: judge each field by its example value.
```

→ **table**, paper, “Chemical Elements”: primary `col7`, secondary `none`, badge `col5`, image `none`, date `none`, columns `col7, col1, col4, col3, col5, col6`, sort `col4`, group `none`. _Element data with numeric properties; table for comparison_

### 10. library loans (`train-7000646-0`; dropped 1, noise 5, keys pascal, array)

```
40 rows. Fields:
- Borrower: short text, varies, e.g. "Yuki Fischer"
- BookTitle: short text, unique per row, e.g. "Engine of the Northern Forest"
- Borrowed: date, varies, e.g. "2026-08-14"
- DueBack: date, varies, e.g. "2027-09-16"
- Overdue: boolean, category, e.g. "true"
- Branch: short text, category, e.g. "Harbor"
- source: short text, category, e.g. "api"
- self_url: link, unique per row, e.g. "https://api.example.com/self/866"
- tenant_id: number, varies, e.g. "2"
- checksum: short text, unique per row, e.g. "a00df2364baf65ff2e19c09de4ad96b4"
- etag: short text, unique per row, e.g. "8c7e9b07ef9d6732"
Rows are dated events: timeline fits if order in time matters.
```

→ **timeline**, editorial, “Library Loans”: primary `BookTitle`, secondary `Borrower`, badge `Overdue`, image `none`, date `Borrowed`, columns `BookTitle, Borrower, Borrowed, DueBack, Overdue, Branch`, sort `Borrowed` desc, group `none`. _Dated book loans; editorial style for books, timeline layout_

### 11. cars (`train-7000375-0`; dropped 4, keys same, nested under details, array)

```
10 rows. Fields:
- make: short text, varies, e.g. "Skoda"
- details.model: short text, unique per row, e.g. "Valley"
- details.fuel: short text, category, e.g. "hybrid"
- details.seller: short text, category, e.g. "dealer"
```

→ **list**, paper, “Vehicle Listings”: primary `details.model`, secondary `make`, badge `details.fuel`, image `none`, date `none`, columns `details.model, make, details.fuel, details.seller`, sort `none`, group `none`. _Short items with model as primary, fuel type as badge_

### 12. server metrics (`train-7000156-0`; noise 2, keys pascal, numbers as text, array)

```
20 rows. Fields:
- Host: short text, varies, e.g. "db-7"
- CpuPct: number, varies, e.g. "24"
- MemPct: number, varies, e.g. "96"
- DiskPct: number, varies, e.g. "26"
- LoadAvg: number, unique per row, e.g. "5.86"
- Healthy: boolean, category, e.g. "false"
- Region: short text, category, e.g. "ap-northeast"
- revision: number, varies, e.g. "9"
- uuid: short text, unique per row, e.g. "abd3293c-521a-4fda-17a5-d6ffc7976701"
The viewer asks: sort by disk use
```

→ **table**, terminal, “Host Health Metrics”: primary `Host`, secondary `none`, badge `Healthy`, image `none`, date `none`, columns `Host, CpuPct, MemPct, DiskPct, LoadAvg, Healthy`, sort `DiskPct` desc, group `none`. _Viewer asks sort by disk use; infrastructure metrics suit terminal table_

### 13. video games (`train-7000848-0`; dropped 1, keys abbrev, gaps, array)

```
24 rows. Fields:
- ttl: short text, unique per row, e.g. "The Red Machine"
- pltf: short text, varies, 3 empty, e.g. "C64"
- dvlp: short text, varies, 1 empty, e.g. "Island Games"
- mtsc: number, varies, 4 empty, e.g. "79"
- gnr: short text, varies, 1 empty, e.g. "platformer"
- cvr: image, varies, 7 empty, e.g. "(image url)"
There is an image field: use gallery.
```

→ **gallery**, workbench, “Retro Game Collection”: primary `ttl`, secondary `dvlp`, badge `gnr`, image `cvr`, date `none`, columns `ttl, pltf, dvlp, mtsc, gnr`, sort `mtsc` desc, group `none`. _Games with cover art, workbench style for retro platforms_

### 14. invoices (`train-7000094-0`; dropped 2, noise 1, keys upper, matrix)

```
4 rows. Fields:
- INVOICE_NO: short text, unique per row, e.g. "INV-2026820"
- CUSTOMER: short text, unique per row, e.g. "Hidden Engine Inc"
- ISSUED: date, unique per row, e.g. "2025-05-09"
- AMOUNT: number, unique per row, e.g. "14963.51"
- DAYS_OVERDUE: number, unique per row, e.g. "10"
- version: number, unique per row, e.g. "12"
Rows are dated events: timeline fits if order in time matters.
The viewer asks: sort by amount
```

→ **table**, paper, “Overdue Invoices”: primary `CUSTOMER`, secondary `none`, badge `none`, image `none`, date `ISSUED`, columns `CUSTOMER, INVOICE_NO, ISSUED, AMOUNT, DAYS_OVERDUE`, sort `AMOUNT` desc, group `none`. _Sorted by amount as requested, highest first by default_

### 15. stock quotes (`train-7000663-0`; dropped 2, noise 2, keys cryptic, array)

```
47 rows. Fields:
- field_2: date, unique per row, e.g. "2026-01-01"
- field_1: number, unique per row, e.g. "109.77"
- field_4: number, unique per row, e.g. "109.5"
- field_3: number, varies, e.g. "97.89"
- uuid: short text, unique per row, e.g. "b28af324-4bae-482b-fc55-39889bc48693"
- tenant_id: number, varies, e.g. "1"
Rows are dated events: timeline fits if order in time matters. Field names are codes: judge each field by its example value.
```

→ **table**, terminal, “Daily Price Data”: primary `field_2`, secondary `none`, badge `none`, image `none`, date `field_2`, columns `field_2, field_1, field_4, field_3`, sort `field_2`, group `none`. _numeric price series over dates, table for comparison_

### 16. stock quotes (`train-7000767-0`; dropped 1, keys same, items)

```
42 rows. Fields:
- date: date, unique per row, e.g. "2026-01-01"
- open: number, unique per row, e.g. "109.03"
- low: number, varies, e.g. "94.38"
- close: number, unique per row, e.g. "106.45"
- volume: number, unique per row, e.g. "5187246"
Rows are dated events: timeline fits if order in time matters.
The viewer asks: make it elegant, like a book
```

→ **table**, editorial, “Stock Price History”: primary `date`, secondary `none`, badge `none`, image `none`, date `date`, columns `date, open, low, close, volume`, sort `date`, group `none`. _Numeric price data as table, editorial per request_

### 17. job postings (`train-7001052-1`; dropped 1, noise 1, keys upper, html, response)

```
3 rows. Fields:
- ROLE: short text, unique per row, e.g. "Junior Data Analyst"
- COMPANY: short text, unique per row, e.g. "WildWorks"
- SALARY_MAX: number, unique per row, e.g. "250000"
- POSTED: date, unique per row, e.g. "2026-09-25"
- REMOTE_OK: boolean, category, e.g. "true"
- DESCRIPTION: long text, unique per row, e.g. "We are a small team building The pale river turn"
- APPLY_URL: link, unique per row, e.g. "https://api.example.com/jobs/8835"
- self_url: link, unique per row, e.g. "https://api.example.com/self/4597"
There is a long text field: use cards, with it as secondary. Rows are dated events: timeline fits if order in time matters.
The viewer asks: one section per remote or not
```

→ **cards**, paper, “Job Postings”: primary `ROLE`, secondary `DESCRIPTION`, badge `REMOTE_OK`, image `none`, date `POSTED`, columns `ROLE, COMPANY, SALARY_MAX, POSTED, REMOTE_OK`, sort `POSTED` desc, group `REMOTE_OK`. _Viewer asks grouping by remote status_

### 18. photos (`train-7000003-0`; noise 1, keys cryptic, items)

```
17 rows. Fields:
- field_7: short text, unique per row, e.g. "33c4897d-99ba-4bb5-6083-a813ae53377c"
- field_4: short text, unique per row, e.g. "Winter bridge at night"
- field_6: image, unique per row, e.g. "(image url)"
- field_2: date, unique per row, e.g. "2024-04-09"
- field_3: short text, varies, e.g. "X100V"
- field_5: number, unique per row, e.g. "2655"
- field_1: short text, category, e.g. "Travel"
- source: short text, category, e.g. "import"
There is an image field: use gallery. Field names are codes: judge each field by its example value.
The viewer asks: photo grid
```

→ **gallery**, paper, “Photo Collection”: primary `field_4`, secondary `field_3`, badge `field_1`, image `field_6`, date `field_2`, columns `field_4, field_1, field_3, field_2, field_5`, sort `field_2` desc, group `none`. _Viewer wants photo grid; field_4 is title, field_6 is image_

### 19. product reviews (`train-7001201-1`; dropped 1, noise 1, keys same, array)

```
11 rows. Fields:
- reviewer: short text, varies, e.g. "Priya"
- stars: number, category, e.g. "1"
- headline: short text, category, e.g. "Love it"
- verified_purchase: boolean, category, e.g. "false"
- helpful_votes: number, unique per row, e.g. "207"
- date: date, unique per row, e.g. "2024-10-01"
Rows are dated events: timeline fits if order in time matters.
The viewer asks: show the most helpful ones first
```

→ **list**, paper, “Product Reviews”: primary `headline`, secondary `reviewer`, badge `verified_purchase`, image `none`, date `date`, columns `headline, reviewer, stars, helpful_votes, verified_purchase, date`, sort `helpful_votes` desc, group `none`. _Most helpful first means descending sort on helpful_votes_

### 20. albums (`train-7000755-0`; dropped 2, noise 2, keys same, array)

```
3 rows. Fields:
- album: short text, unique per row, e.g. "Island of the Wild Letter"
- band: short text, unique per row, e.g. "Lost Harbor"
- year: number, unique per row, e.g. "1977"
- label: short text, category, e.g. "Hammer"
- format: short text, unique per row, e.g. "CD"
- source: short text, category, e.g. "manual"
- version: number, unique per row, e.g. "31"
```

→ **list**, editorial, “Album Collection”: primary `album`, secondary `band`, badge `label`, image `none`, date `none`, columns `album, band, year, label, format`, sort `year`, group `none`. _music albums, editorial style for media content_

