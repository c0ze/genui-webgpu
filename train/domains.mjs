// Synthetic data domains for the training set. Each domain makes one row from a
// seeded random source; train/synth.mjs then varies the keys, drops and adds
// fields and wraps the rows in the shapes real backends use. Values are made
// up: only the shapes and kinds matter. `sort` and `group` name fields a viewer
// would plausibly sort or group by (with the words a viewer would use).

const FIRST = ["Ada", "Kenji", "Maria", "Tomas", "Aylin", "Priya", "Lars", "Chen", "Fatima", "Noah", "Yuki", "Elena", "Omar", "Sofia", "Mehmet", "Ines", "Ravi", "Hana", "Lucas", "Zeynep", "Ivan", "Grace", "Mateo", "Amara"];
const LAST = ["Okafor", "Tanaka", "Silva", "Novak", "Yilmaz", "Sharma", "Berg", "Wang", "Haddad", "Klein", "Sato", "Petrova", "Rossi", "Kaya", "Dubois", "Moreau", "Nakamura", "Costa", "Fischer", "Lindqvist", "Ortiz", "Demir", "Mensah", "Larsen"];
const CITY = ["Tokyo", "Lisbon", "Nairobi", "Oslo", "Lima", "Izmir", "Osaka", "Montreal", "Seville", "Krakow", "Hanoi", "Perth", "Bogota", "Tallinn", "Accra", "Busan", "Porto", "Graz", "Cusco", "Sapporo"];
const COUNTRY = ["Japan", "Portugal", "Kenya", "Norway", "Peru", "Turkey", "Canada", "Spain", "Poland", "Vietnam", "Australia", "Colombia", "Estonia", "Ghana", "Korea", "Austria", "Chile", "Brazil"];
const ADJ = ["quiet", "bright", "old", "small", "red", "northern", "hidden", "silver", "broken", "long", "wild", "last", "iron", "pale", "golden", "lost", "second", "winter"];
const NOUN = ["river", "garden", "machine", "harbor", "signal", "forest", "letter", "engine", "island", "mirror", "bridge", "lantern", "valley", "orchard", "station", "tower", "season", "circuit"];
const VERB = ["moves", "returns", "waits", "breaks", "opens", "follows", "burns", "turns", "holds", "falls"];

export const cap = (s) => s[0].toUpperCase() + s.slice(1);
const person = (r) => `${r.pick(FIRST)} ${r.pick(LAST)}`;
const phrase = (r) => `The ${cap(r.pick(ADJ))} ${cap(r.pick(NOUN))}`;
const sentence = (r) => `The ${r.pick(ADJ)} ${r.pick(NOUN)} ${r.pick(VERB)} when the ${r.pick(ADJ)} ${r.pick(NOUN)} ${r.pick(VERB)}.`;
const para = (r, lead = "") => (lead + " " + Array.from({ length: r.int(3, 5) }, () => sentence(r)).join(" ")).trim();
const pad = (n) => String(n).padStart(2, "0");
const date = (r, from = 2018, to = 2026) => `${r.int(from, to)}-${pad(r.int(1, 12))}-${pad(r.int(1, 28))}`;
const stamp = (r, from = 2025, to = 2026) => `${date(r, from, to)}T${pad(r.int(0, 23))}:${pad(r.int(0, 59))}:${pad(r.int(0, 59))}Z`;
const img = (r, what) => `https://img.example.${r.pick(["com", "net", "org"])}/${what}/${r.int(1000, 99999)}.${r.pick(["jpg", "png", "webp", "jpg"])}`;
const link = (r, what) => `https://api.example.com/${what}/${r.int(1, 9999)}`;
const hex = (r, n) => Array.from({ length: n }, () => "0123456789abcdef"[r.int(0, 15)]).join("");
const uuid = (r) => `${hex(r, 8)}-${hex(r, 4)}-4${hex(r, 3)}-${hex(r, 4)}-${hex(r, 12)}`;
const money = (r, a, b) => Math.round(r.float(a, b) * 100) / 100;
const title = (r) => r.pick([() => phrase(r), () => `${cap(r.pick(ADJ))} ${cap(r.pick(NOUN))}s`, () => `${cap(r.pick(NOUN))} of the ${cap(r.pick(ADJ))} ${cap(r.pick(NOUN))}`])();

// i is the row's index: some domains count up (versions, ranks, hours).
export const DOMAINS = [
  { name: "products", row: (r) => ({ sku: `SKU-${r.int(10000, 99999)}`, name: `${cap(r.pick(ADJ))} ${r.pick(["Kettle", "Lamp", "Backpack", "Headphones", "Mug", "Chair", "Notebook", "Jacket", "Blender", "Watch"])}`, category: r.pick(["Kitchen", "Home", "Outdoor", "Audio", "Office"]), price: money(r, 5, 400), in_stock: r.bool(0.7), rating: Math.round(r.float(2.5, 5) * 10) / 10, photo: img(r, "products") }),
    sort: [["price", "price", "cheapest"], ["rating", "rating", "best rated"]], group: [["category", "category"]] },
  { name: "employees", row: (r) => ({ employee_id: r.int(100, 999), full_name: person(r), department: r.pick(["Sales", "Engineering", "Support", "Finance", "Design"]), title: r.pick(["Manager", "Engineer", "Analyst", "Lead", "Associate"]), hired: date(r, 2010, 2026), salary: r.int(38, 160) * 1000, remote: r.bool(0.4), email: `${r.pick(FIRST).toLowerCase()}@corp.example` }),
    sort: [["salary", "salary", "highest paid"], ["hired", "hire date", "most recent hires"]], group: [["department", "department"]] },
  { name: "earthquakes", row: (r) => ({ place: `${r.int(2, 80)} km ${r.pick(["N", "S", "E", "W", "NE", "SW"])} of ${r.pick(CITY)}`, magnitude: Math.round(r.float(2, 7.5) * 10) / 10, depth_km: Math.round(r.float(1, 300) * 10) / 10, time: stamp(r), tsunami: r.bool(0.1), alert: r.pick(["green", "green", "yellow", "orange"]), url: link(r, "events") }),
    sort: [["magnitude", "magnitude", "strongest"], ["depth_km", "depth", "deepest"]], group: [["alert", "alert level"]] },
  { name: "git commits", row: (r) => ({ sha: hex(r, 40), message: r.pick(["Fix", "Add", "Refactor", "Remove", "Update"]) + ` ${r.pick(NOUN)} ${r.pick(["handling", "cache", "parser", "tests", "docs", "config"])}`, author: person(r), date: stamp(r), additions: r.int(0, 900), deletions: r.int(0, 400), verified: r.bool(0.8) }),
    sort: [["additions", "lines added", "biggest changes"], ["date", "date", "newest"]], group: [["author", "author"]] },
  { name: "songs", row: (r) => ({ track: title(r), artist: `${r.pick(["The", ""])} ${cap(r.pick(ADJ))} ${cap(r.pick(NOUN))}s`.trim(), album: title(r), duration_s: r.int(95, 480), plays: r.int(100, 9000000), explicit: r.bool(0.2), genre: r.pick(["rock", "jazz", "electronic", "folk", "metal", "pop"]) }),
    sort: [["plays", "plays", "most played"], ["duration_s", "length", "longest"]], group: [["genre", "genre"], ["artist", "artist"]] },
  { name: "recipes", row: (r) => ({ recipe: `${cap(r.pick(ADJ))} ${r.pick(["lentil soup", "noodle bowl", "apple tart", "fish stew", "flatbread", "curry", "salad"])}`, cuisine: r.pick(["Turkish", "Japanese", "Italian", "Mexican", "Indian"]), minutes: r.int(10, 180), servings: r.int(1, 8), vegetarian: r.bool(0.5), instructions: para(r, "Chop everything first."), image: img(r, "recipes") }),
    sort: [["minutes", "cooking time", "quickest"]], group: [["cuisine", "cuisine"]] },
  { name: "flights", row: (r) => ({ flight: `${r.pick(["NH", "TK", "LH", "AF", "QF", "KE"])}${r.int(10, 999)}`, from: r.pick(CITY), to: r.pick(CITY), departs: stamp(r, 2026, 2026), status: r.pick(["on time", "delayed", "boarding", "cancelled", "on time"]), gate: `${r.pick(["A", "B", "C", "D"])}${r.int(1, 40)}`, delay_min: r.int(0, 120) }),
    sort: [["delay_min", "delay", "most delayed"], ["departs", "departure", "next departures"]], group: [["status", "status"]] },
  { name: "stock quotes", series: true, row: (r, i) => ({ date: `2026-${pad(1 + Math.floor(i / 28) % 12)}-${pad(1 + i % 28)}`, open: money(r, 90, 110), high: money(r, 105, 120), low: money(r, 80, 95), close: money(r, 90, 110), volume: r.int(100000, 9000000) }),
    sort: [["volume", "volume", "busiest days"], ["close", "closing price", "highest close"]], group: [] },
  { name: "sensor readings", series: true, row: (r, i) => ({ time: `2026-11-${pad(1 + Math.floor(i / 24))}T${pad(i % 24)}:00`, temperature_c: Math.round(r.float(-5, 30) * 10) / 10, humidity: r.int(20, 99), co2_ppm: r.int(380, 1600), battery: r.int(10, 100) }),
    sort: [["co2_ppm", "CO2", "worst air"], ["temperature_c", "temperature", "hottest"]], group: [] },
  { name: "todos", row: (r) => ({ id: r.int(1, 500), task: `${r.pick(["Write", "Review", "Call", "Fix", "Plan", "Order"])} ${r.pick(ADJ)} ${r.pick(NOUN)}`, done: r.bool(0.4), priority: r.pick(["low", "medium", "high"]), due: date(r, 2026, 2027), assignee: r.pick(FIRST), project: r.pick(["website", "launch", "office move", "Q1 plan"]) }),
    sort: [["due", "due date", "most urgent"]], group: [["priority", "priority"], ["assignee", "person"], ["project", "project"]] },
  { name: "invoices", row: (r) => ({ invoice_no: `INV-${r.int(2025000, 2026999)}`, customer: `${cap(r.pick(ADJ))} ${cap(r.pick(NOUN))} ${r.pick(["Ltd", "GmbH", "KK", "Inc"])}`, issued: date(r, 2025, 2026), amount: money(r, 50, 20000), currency: r.pick(["EUR", "USD", "JPY"]), paid: r.bool(0.6), days_overdue: r.int(0, 90) }),
    sort: [["amount", "amount", "largest"], ["days_overdue", "days overdue", "most overdue"]], group: [["currency", "currency"], ["paid", "paid or not"]] },
  { name: "movies", row: (r) => ({ title: title(r), year: r.int(1950, 2026), director: person(r), runtime: r.int(78, 190), score: Math.round(r.float(4, 9.5) * 10) / 10, poster: img(r, "posters"), overview: para(r, "A story about loss and return."), genre: r.pick(["drama", "comedy", "horror", "sci-fi", "documentary"]) }),
    sort: [["score", "score", "best"], ["year", "year", "newest"]], group: [["genre", "genre"]] },
  { name: "books", row: (r) => ({ title: title(r), author: person(r), published: r.int(1850, 2026), pages: r.int(90, 1100), isbn: `978${r.int(1000000000, 1999999999)}`, language: r.pick(["en", "tr", "ja", "de", "fr"]), subjects: `${r.pick(NOUN)}, ${r.pick(NOUN)}`, cover_url: img(r, "covers") }),
    sort: [["pages", "pages", "longest"], ["published", "year", "oldest"]], group: [["language", "language"]] },
  { name: "github repos", row: (r) => ({ full_name: `${r.pick(FIRST).toLowerCase()}/${r.pick(ADJ)}-${r.pick(NOUN)}`, description: `${cap(r.pick(ADJ))} ${r.pick(NOUN)} toolkit for ${r.pick(["Go", "Rust", "the web", "Amiga", "data"])}`, stargazers_count: r.int(0, 80000), forks_count: r.int(0, 9000), language: r.pick(["Go", "Rust", "C", "TypeScript", "Python", "Ruby"]), archived: r.bool(0.1), pushed_at: stamp(r, 2020, 2026), html_url: link(r, "repos") }),
    sort: [["stargazers_count", "stars", "most popular"], ["pushed_at", "last push", "recently active"]], group: [["language", "language"]] },
  { name: "support tickets", row: (r) => ({ ticket: r.int(1000, 9999), subject: `${cap(r.pick(["cannot", "unable to", "error when"]))} ${r.pick(["log in", "export", "pay", "upload", "sync"])}`, body: para(r, "Hello, since yesterday"), state: r.pick(["new", "open", "pending", "solved"]), priority: r.pick(["P1", "P2", "P3"]), created: stamp(r), customer: person(r) }),
    sort: [["created", "date", "oldest first"]], group: [["state", "status"], ["priority", "priority"]] },
  { name: "daily weather", series: true, row: (r, i) => ({ day: `2026-12-${pad(1 + i % 28)}`, max_c: r.int(2, 30), min_c: r.int(-8, 15), rain_mm: Math.round(r.float(0, 30) * 10) / 10, wind_kmh: r.int(0, 70), summary: r.pick(["sunny", "cloudy", "rain", "snow", "storms"]) }),
    sort: [["rain_mm", "rain", "wettest"], ["max_c", "temperature", "warmest"]], group: [["summary", "conditions"]] },
  { name: "football results", row: (r) => ({ match_date: date(r, 2025, 2026), home: `${r.pick(CITY)} FC`, away: `${r.pick(CITY)} United`, home_goals: r.int(0, 5), away_goals: r.int(0, 5), attendance: r.int(2000, 70000), competition: r.pick(["League", "Cup", "Friendly"]) }),
    sort: [["attendance", "attendance", "biggest crowds"]], group: [["competition", "competition"]] },
  { name: "player stats", row: (r) => ({ player: person(r), team: r.pick(CITY), position: r.pick(["GK", "DF", "MF", "FW"]), games: r.int(1, 38), goals: r.int(0, 30), assists: r.int(0, 20), minutes: r.int(30, 3400), yellow_cards: r.int(0, 12) }),
    sort: [["goals", "goals", "top scorers"], ["assists", "assists", "most assists"]], group: [["position", "position"], ["team", "team"]] },
  { name: "cities", row: (r) => ({ city: r.pick(CITY), country: r.pick(COUNTRY), population: r.int(50000, 14000000), area_km2: r.int(40, 6000), elevation_m: r.int(0, 3400), capital: r.bool(0.3), founded: r.int(-700, 1900) }),
    sort: [["population", "population", "largest"], ["elevation_m", "elevation", "highest"]], group: [["country", "country"]] },
  { name: "countries", row: (r) => ({ name: r.pick(COUNTRY), capital: r.pick(CITY), region: r.pick(["Europe", "Asia", "Africa", "Americas", "Oceania"]), population: r.int(1000000, 300000000), gdp_per_capita: r.int(900, 90000), flag: img(r, "flags"), landlocked: r.bool(0.2) }),
    sort: [["population", "population", "most populous"], ["gdp_per_capita", "GDP per person", "richest"]], group: [["region", "region"]] },
  { name: "server metrics", row: (r) => ({ host: `${r.pick(["web", "db", "cache", "worker"])}-${r.int(1, 24)}`, cpu_pct: r.int(1, 100), mem_pct: r.int(5, 99), disk_pct: r.int(10, 99), load_avg: Math.round(r.float(0, 16) * 100) / 100, healthy: r.bool(0.85), region: r.pick(["eu-west", "us-east", "ap-northeast"]) }),
    sort: [["cpu_pct", "CPU", "busiest"], ["disk_pct", "disk use", "fullest disks"]], group: [["region", "region"], ["healthy", "health"]] },
  { name: "app logs", row: (r) => ({ ts: stamp(r, 2026, 2026), level: r.pick(["debug", "info", "info", "warn", "error"]), service: r.pick(["api", "auth", "billing", "search"]), message: `${r.pick(["request", "job", "query", "cache"])} ${r.pick(["completed", "failed", "slow", "retried", "timed out"])}`, latency_ms: r.int(1, 9000), trace_id: hex(r, 16) }),
    sort: [["latency_ms", "latency", "slowest"], ["ts", "time", "latest"]], group: [["level", "level"], ["service", "service"]] },
  { name: "calendar events", row: (r) => ({ summary: `${r.pick(["Standup", "Dentist", "Review", "Lunch with", "Flight to", "Workshop:"])} ${r.pick([r.pick(FIRST), r.pick(CITY), r.pick(NOUN)])}`, start: stamp(r, 2026, 2026), end: stamp(r, 2026, 2026), location: r.pick(CITY), calendar: r.pick(["work", "home", "travel"]), all_day: r.bool(0.15) }),
    sort: [["start", "start time", "soonest"]], group: [["calendar", "calendar"]] },
  { name: "photos", row: (r) => ({ id: uuid(r), caption: `${cap(r.pick(ADJ))} ${r.pick(NOUN)} at ${r.pick(["dawn", "dusk", "noon", "night"])}`, url: img(r, "photos"), taken: date(r, 2015, 2026), camera: r.pick(["X100V", "A7 IV", "Pixel 9", "iPhone 16", "GR III"]), likes: r.int(0, 5000), album: r.pick(["Travel", "Family", "Street", "Nature"]) }),
    sort: [["likes", "likes", "most liked"], ["taken", "date", "newest"]], group: [["album", "album"], ["camera", "camera"]] },
  { name: "news articles", row: (r) => ({ headline: `${cap(r.pick(ADJ))} ${r.pick(NOUN)} ${r.pick(VERB)} in ${r.pick(CITY)}`, section: r.pick(["World", "Tech", "Sport", "Culture", "Business"]), byline: person(r), published_at: stamp(r), body: para(r, `${r.pick(CITY)} —`), word_count: r.int(200, 3000), image_url: img(r, "news") }),
    sort: [["published_at", "date", "latest"], ["word_count", "length", "longest"]], group: [["section", "section"]] },
  { name: "product reviews", row: (r) => ({ reviewer: r.pick(FIRST), stars: r.int(1, 5), headline: r.pick(["Great value", "Broke after a week", "Does the job", "Love it", "Not as shown"]), review_text: para(r, "I bought this for my kitchen."), verified_purchase: r.bool(0.7), helpful_votes: r.int(0, 300), date: date(r, 2024, 2026) }),
    sort: [["helpful_votes", "helpfulness", "most helpful"], ["stars", "stars", "worst reviews"]], group: [["stars", "rating"]] },
  { name: "podcast episodes", row: (r) => ({ episode: r.int(1, 300), title: `${cap(r.pick(ADJ))} ${r.pick(NOUN)}s, with ${person(r)}`, released: date(r, 2020, 2026), duration_min: r.int(15, 180), show_notes: para(r, "This week we talk about"), downloads: r.int(500, 400000) }),
    sort: [["downloads", "downloads", "most listened"], ["released", "release date", "latest"]], group: [] },
  { name: "courses", row: (r) => ({ code: `${r.pick(["CS", "MA", "PH", "EC", "HI"])}${r.int(100, 499)}`, course_title: `${cap(r.pick(["intro to", "advanced", "applied", "history of"]))} ${r.pick(NOUN)}s`, instructor: person(r), credits: r.int(1, 6), enrolled: r.int(5, 400), level: r.pick(["undergrad", "graduate"]), online: r.bool(0.3) }),
    sort: [["enrolled", "enrolment", "most popular"], ["credits", "credits", "most credits"]], group: [["level", "level"], ["instructor", "teacher"]] },
  { name: "restaurants", row: (r) => ({ name: `${cap(r.pick(ADJ))} ${cap(r.pick(NOUN))}`, cuisine: r.pick(["ramen", "sushi", "tapas", "kebab", "pizza", "vegan"]), neighborhood: r.pick(["Shibuya", "Kadikoy", "Alfama", "Mitte", "Gion"]), price_level: r.pick(["$", "$$", "$$$"]), rating: Math.round(r.float(3, 5) * 10) / 10, reviews: r.int(3, 4000), photo: img(r, "restaurants"), open_now: r.bool(0.6) }),
    sort: [["rating", "rating", "best rated"], ["reviews", "reviews", "most reviewed"]], group: [["cuisine", "cuisine"], ["neighborhood", "area"]] },
  { name: "real estate", row: (r) => ({ address: `${r.int(1, 300)} ${cap(r.pick(NOUN))} ${r.pick(["Street", "Road", "Lane"])}`, city: r.pick(CITY), price: r.int(80, 2500) * 1000, bedrooms: r.int(0, 6), area_m2: r.int(25, 400), listed: date(r, 2025, 2026), type: r.pick(["flat", "house", "studio"]), thumbnail: img(r, "listings"), description: para(r, "Bright home near the station.") }),
    sort: [["price", "price", "cheapest"], ["area_m2", "size", "biggest"]], group: [["type", "type"], ["city", "city"]] },
  { name: "bank transactions", row: (r) => ({ booked: date(r, 2026, 2026), payee: r.pick(["Lawson", "Amazon", "Rent", "Salary", "Electric Co", "Cafe Moca", "Train pass"]), amount: money(r, -900, 3000), balance: money(r, 100, 20000), category: r.pick(["groceries", "income", "housing", "transport", "eating out"]), reference: hex(r, 10).toUpperCase() }),
    sort: [["amount", "amount", "biggest spending"], ["booked", "date", "latest"]], group: [["category", "category"]] },
  { name: "cars", row: (r) => ({ make: r.pick(["Toyota", "Volvo", "Fiat", "Mazda", "Skoda", "Kia"]), model: cap(r.pick(NOUN)), year: r.int(2005, 2026), mileage_km: r.int(0, 250000), fuel: r.pick(["petrol", "diesel", "electric", "hybrid"]), price_eur: r.int(2000, 60000), image: img(r, "cars"), seller: r.pick(["dealer", "private"]) }),
    sort: [["price_eur", "price", "cheapest"], ["mileage_km", "mileage", "lowest mileage"]], group: [["fuel", "fuel"], ["make", "brand"]] },
  { name: "job postings", row: (r) => ({ role: `${r.pick(["Senior", "Junior", "Staff", ""])} ${r.pick(["Backend Engineer", "Designer", "Data Analyst", "Product Manager", "SRE"])}`.trim(), company: `${cap(r.pick(ADJ))}${r.pick(["ly", "io", "Labs", "Works"])}`, location: r.pick([...CITY, "Remote"]), salary_max: r.int(40, 250) * 1000, posted: date(r, 2026, 2026), remote_ok: r.bool(0.5), description: para(r, "We are a small team building"), apply_url: link(r, "jobs") }),
    sort: [["salary_max", "salary", "best paid"], ["posted", "date", "newest"]], group: [["location", "location"], ["remote_ok", "remote or not"]] },
  { name: "chat messages", row: (r) => ({ from: r.pick(FIRST), text: r.bool(0.5) ? sentence(r) : para(r, "So about tomorrow,"), sent: stamp(r, 2026, 2026), channel: r.pick(["#general", "#dev", "#random"]), reactions: r.int(0, 30), edited: r.bool(0.1) }),
    sort: [["reactions", "reactions", "most reacted"], ["sent", "time", "latest"]], group: [["channel", "channel"], ["from", "sender"]] },
  { name: "ci builds", row: (r) => ({ build: r.int(1000, 9999), branch: r.pick(["main", "dev", "feature/login", "fix/crash", "release/2.1"]), result: r.pick(["passed", "failed", "passed", "cancelled"]), duration_s: r.int(30, 3600), started: stamp(r, 2026, 2026), commit: hex(r, 7), tests_failed: r.int(0, 25) }),
    sort: [["duration_s", "duration", "slowest"], ["tests_failed", "failures", "most failures"]], group: [["result", "result"], ["branch", "branch"]] },
  { name: "npm packages", row: (r) => ({ package: `${r.pick(ADJ)}-${r.pick(NOUN)}`, version: `${r.int(0, 9)}.${r.int(0, 30)}.${r.int(0, 20)}`, weekly_downloads: r.int(10, 40000000), license: r.pick(["MIT", "Apache-2.0", "ISC", "BSD-3-Clause"]), description: `${cap(r.pick(ADJ))} ${r.pick(NOUN)} utilities`, last_publish: date(r, 2019, 2026), deprecated: r.bool(0.05) }),
    sort: [["weekly_downloads", "downloads", "most used"]], group: [["license", "license"]] },
  { name: "video games", row: (r) => ({ title: title(r), platform: r.pick(["Amiga", "PC", "Switch", "PS5", "C64", "Mega Drive"]), released: r.int(1982, 2026), developer: `${cap(r.pick(NOUN))} ${r.pick(["Soft", "Games", "Studio", "Interactive"])}`, metascore: r.int(40, 98), cover: img(r, "covers"), genre: r.pick(["platformer", "shooter", "RPG", "puzzle", "racing", "strategy"]) }),
    sort: [["metascore", "score", "best"], ["released", "year", "oldest"]], group: [["platform", "platform"], ["genre", "genre"]] },
  { name: "workouts", row: (r) => ({ date: date(r, 2026, 2026), activity: r.pick(["run", "ride", "swim", "walk", "climb"]), distance_km: Math.round(r.float(1, 60) * 10) / 10, duration_min: r.int(10, 240), avg_hr: r.int(95, 175), calories: r.int(80, 2500), notes: r.pick(["easy", "intervals", "hilly", "", "felt strong"]) }),
    sort: [["distance_km", "distance", "longest"], ["calories", "calories", "hardest"]], group: [["activity", "activity"]] },
  { name: "nutrition", row: (r) => ({ food: r.pick(["oats", "egg", "rice", "tofu", "apple", "salmon", "lentils", "yogurt", "almonds", "spinach"]), serving_g: r.int(30, 250), kcal: r.int(20, 600), protein_g: Math.round(r.float(0, 40) * 10) / 10, fat_g: Math.round(r.float(0, 50) * 10) / 10, carbs_g: Math.round(r.float(0, 80) * 10) / 10, vegan: r.bool(0.6) }),
    sort: [["protein_g", "protein", "most protein"], ["kcal", "calories", "lightest"]], group: [["vegan", "vegan or not"]] },
  { name: "planets", row: (r) => ({ name: `${r.pick(["Kepler", "TOI", "HD", "Gliese"])}-${r.int(10, 2000)} ${r.pick(["b", "c", "d"])}`, star: `${r.pick(["Kepler", "TOI", "HD"])}-${r.int(10, 2000)}`, discovered: r.int(1995, 2026), method: r.pick(["transit", "radial velocity", "imaging", "microlensing"]), radius_earth: Math.round(r.float(0.5, 20) * 100) / 100, orbital_days: Math.round(r.float(0.5, 4000) * 10) / 10, distance_ly: r.int(4, 8000) }),
    sort: [["distance_ly", "distance", "nearest"], ["radius_earth", "size", "biggest"]], group: [["method", "discovery method"]] },
  { name: "chemical elements", row: (r, i) => ({ number: i + 1, symbol: r.pick(["H", "He", "Li", "C", "N", "O", "Fe", "Cu", "Ag", "Au"]), name: r.pick(["Hydrogen", "Helium", "Lithium", "Carbon", "Nitrogen", "Oxygen", "Iron", "Copper", "Silver", "Gold"]), mass: Math.round(r.float(1, 200) * 1000) / 1000, group_block: r.pick(["s", "p", "d", "f"]), state: r.pick(["gas", "solid", "liquid"]), melting_c: r.int(-270, 3500) }),
    sort: [["mass", "mass", "heaviest"], ["melting_c", "melting point", "highest melting point"]], group: [["state", "state"], ["group_block", "block"]] },
  { name: "train departures", row: (r) => ({ train: `${r.pick(["Local", "Rapid", "Express", "Limited Exp."])} ${r.int(100, 999)}`, destination: r.pick(CITY), departure: `${pad(r.int(5, 23))}:${pad(r.int(0, 59))}`, platform: r.int(1, 12), delay: r.int(0, 25), line: r.pick(["Odakyu", "Keio", "Chuo", "Nambu"]) }),
    sort: [["delay", "delay", "most delayed"]], group: [["line", "line"]] },
  { name: "library loans", row: (r) => ({ borrower: person(r), book_title: title(r), borrowed: date(r, 2026, 2026), due_back: date(r, 2026, 2027), renewals: r.int(0, 3), overdue: r.bool(0.2), branch: r.pick(["Central", "North", "Harbor"]) }),
    sort: [["due_back", "due date", "due soonest"]], group: [["branch", "branch"], ["overdue", "overdue or not"]] },
  { name: "survey responses", row: (r) => ({ respondent: r.int(1, 2000), age_group: r.pick(["18-24", "25-34", "35-44", "45-64", "65+"]), satisfaction: r.int(1, 10), would_recommend: r.bool(0.6), comment: r.bool(0.6) ? para(r, "Honestly,") : "ok", submitted_at: stamp(r, 2026, 2026), channel: r.pick(["web", "app", "email"]) }),
    sort: [["satisfaction", "satisfaction", "least satisfied"]], group: [["age_group", "age group"], ["channel", "channel"]] },
  { name: "users", row: (r) => ({ username: `${r.pick(FIRST).toLowerCase()}${r.int(1, 99)}`, display_name: person(r), avatar_url: img(r, "avatars"), joined: date(r, 2012, 2026), followers: r.int(0, 100000), role: r.pick(["member", "member", "moderator", "admin"]), verified: r.bool(0.2), bio: r.bool(0.5) ? para(r, "I make things.") : "" }),
    sort: [["followers", "followers", "most followed"], ["joined", "join date", "newest members"]], group: [["role", "role"]] },
  { name: "emails", row: (r) => ({ from: `${r.pick(FIRST)} ${r.pick(LAST)}`, subject: r.pick(["Re: invoice", "Your order shipped", "Meeting notes", "Quick question", "Newsletter #" + r.int(1, 90)]), received: stamp(r, 2026, 2026), snippet: para(r, "Hi, just following up on"), unread: r.bool(0.4), folder: r.pick(["inbox", "updates", "promotions"]), attachments: r.int(0, 4) }),
    sort: [["received", "date", "newest"]], group: [["folder", "folder"], ["unread", "read or unread"]] },
  { name: "bird sightings", row: (r) => ({ species: r.pick(["Grey Heron", "Kingfisher", "Japanese White-eye", "Great Tit", "Black Kite", "Bull-headed Shrike"]), count: r.int(1, 40), observed_on: date(r, 2025, 2026), location: `${r.pick(["Tama River", "Jindai Garden", "Lake", "Park"])} ${r.pick(["north", "south", "bank"])}`, observer: r.pick(FIRST), photo: img(r, "birds"), confirmed: r.bool(0.7) }),
    sort: [["count", "count", "most seen"], ["observed_on", "date", "latest"]], group: [["species", "species"]] },
  { name: "albums", row: (r) => ({ album: title(r), band: `${cap(r.pick(ADJ))} ${cap(r.pick(NOUN))}`, year: r.int(1965, 2026), label: r.pick(["Hammer", "self-released", "Northern Records", "Night Tapes"]), tracks: r.int(4, 18), cover_art: img(r, "albums"), format: r.pick(["LP", "CD", "cassette", "digital"]) }),
    sort: [["year", "year", "oldest"], ["tracks", "tracks", "most tracks"]], group: [["format", "format"], ["label", "label"]] },
  { name: "docker images", row: (r) => ({ repository: `${r.pick(["library", "gand", "internal"])}/${r.pick(NOUN)}`, tag: r.pick(["latest", "1.2", "3.11-slim", "alpine", "2026.11"]), image_id: hex(r, 12), size_mb: r.int(5, 3000), created: stamp(r, 2025, 2026), vulnerabilities: r.int(0, 60) }),
    sort: [["size_mb", "size", "biggest"], ["vulnerabilities", "vulnerabilities", "most vulnerable"]], group: [["tag", "tag"]] },
  { name: "dns records", row: (r) => ({ name: `${r.pick(["www", "api", "mail", "@", "cdn", "vpn"])}.example.tr`, type: r.pick(["A", "AAAA", "CNAME", "MX", "TXT"]), value: r.pick([`192.168.${r.int(0, 255)}.${r.int(1, 254)}`, "ghs.googlehosted.com", "v=spf1 include:_spf.example ~all"]), ttl: r.pick([300, 3600, 86400]), proxied: r.bool(0.5) }),
    sort: [["ttl", "TTL", "shortest TTL"]], group: [["type", "record type"]] },
  { name: "sales by region", row: (r) => ({ region: r.pick(["North", "South", "East", "West", "Central"]), quarter: r.pick(["Q1", "Q2", "Q3", "Q4"]), revenue: r.int(10000, 900000), units: r.int(100, 20000), margin_pct: Math.round(r.float(5, 45) * 10) / 10, target_met: r.bool(0.5) }),
    sort: [["revenue", "revenue", "best regions"], ["margin_pct", "margin", "highest margin"]], group: [["region", "region"], ["quarter", "quarter"]] },
  { name: "ab tests", row: (r) => ({ experiment: `${r.pick(["checkout", "signup", "pricing", "onboarding"])}-${r.pick(["button", "copy", "layout", "email"])}`, variant: r.pick(["A", "B", "C"]), visitors: r.int(500, 90000), conversions: r.int(10, 4000), conversion_rate: Math.round(r.float(0.5, 15) * 100) / 100, significant: r.bool(0.3) }),
    sort: [["conversion_rate", "conversion", "best converting"]], group: [["experiment", "experiment"], ["variant", "variant"]] },
  // ---- held out from training: eval only (train/synth.mjs EVAL_DOMAINS) ----
  { name: "wines", row: (r) => ({ wine: `${r.pick(["Chateau", "Bodega", "Domaine", "Tenuta"])} ${cap(r.pick(NOUN))}`, grape: r.pick(["Syrah", "Riesling", "Tempranillo", "Nebbiolo", "Pinot Noir"]), vintage: r.int(1995, 2024), country: r.pick(["France", "Spain", "Italy", "Chile", "Georgia"]), price: money(r, 8, 300), points: r.int(80, 99), label_image: img(r, "wines"), tasting_notes: para(r, "Dark cherry and leather.") }),
    sort: [["points", "points", "best"], ["price", "price", "cheapest"]], group: [["country", "country"], ["grape", "grape"]] },
  { name: "airports", row: (r) => ({ iata: `${"ABCDEFGHKLMNOPRSTUVZ"[r.int(0, 19)]}${"ABCDEFGHKLMNOPRSTUVZ"[r.int(0, 19)]}${"ABCDEFGHKLMNOPRSTUVZ"[r.int(0, 19)]}`, airport: `${r.pick(CITY)} ${r.pick(["International", "Regional", "Airport"])}`, country: r.pick(COUNTRY), passengers_2025: r.int(100000, 80000000), runways: r.int(1, 6), elevation_ft: r.int(0, 9000), hub: r.bool(0.3) }),
    sort: [["passengers_2025", "passengers", "busiest"]], group: [["country", "country"]] },
  { name: "conference talks", row: (r) => ({ talk: `${cap(r.pick(ADJ))} ${r.pick(NOUN)}s in production`, speaker: person(r), track: r.pick(["Systems", "Web", "AI", "Games"]), slot: stamp(r, 2026, 2026), room: r.pick(["Hall A", "Hall B", "Room 3"]), abstract: para(r, "In this talk I show"), level: r.pick(["beginner", "intermediate", "advanced"]) }),
    sort: [["slot", "time", "earliest"]], group: [["track", "track"], ["room", "room"]] },
  { name: "pets for adoption", row: (r) => ({ pet_name: r.pick(["Mochi", "Biscuit", "Luna", "Pasha", "Kiri", "Tofu", "Pepper"]), species: r.pick(["cat", "dog", "rabbit"]), age_years: r.int(0, 14), sex: r.pick(["female", "male"]), shelter: r.pick(CITY) + " Shelter", photo_url: img(r, "pets"), story: para(r, "Found near the river,"), vaccinated: r.bool(0.8) }),
    sort: [["age_years", "age", "youngest"]], group: [["species", "species"], ["shelter", "shelter"]] },
  { name: "kubernetes pods", row: (r) => ({ pod: `${r.pick(["api", "web", "worker", "redis"])}-${hex(r, 5)}-${hex(r, 5)}`, namespace: r.pick(["default", "prod", "staging", "monitoring"]), phase: r.pick(["Running", "Running", "Pending", "CrashLoopBackOff", "Completed"]), restarts: r.int(0, 40), cpu_m: r.int(1, 2000), memory_mi: r.int(16, 4096), node: `node-${r.int(1, 9)}`, age: `${r.int(1, 90)}d` }),
    sort: [["restarts", "restarts", "most restarts"], ["memory_mi", "memory", "hungriest"]], group: [["namespace", "namespace"], ["phase", "status"]] },
  { name: "sleep log", series: true, row: (r, i) => ({ night: `2026-11-${pad(1 + i % 28)}`, asleep_h: Math.round(r.float(4, 9.5) * 10) / 10, deep_min: r.int(20, 140), awakenings: r.int(0, 9), resting_hr: r.int(48, 70), score: r.int(40, 99) }),
    sort: [["score", "score", "worst nights"], ["asleep_h", "hours slept", "longest sleep"]], group: [] },
  { name: "election results", row: (r) => ({ district: `${r.pick(CITY)} ${r.int(1, 9)}`, candidate: person(r), party: r.pick(["Green", "Labour", "Liberal", "Independent", "Conservative"]), votes: r.int(1000, 90000), share_pct: Math.round(r.float(1, 70) * 10) / 10, elected: r.bool(0.3) }),
    sort: [["votes", "votes", "most votes"]], group: [["party", "party"], ["district", "district"]] },
  { name: "board games", row: (r) => ({ game: `${cap(r.pick(NOUN))}s of ${r.pick(CITY)}`, designer: person(r), year_published: r.int(1980, 2026), min_players: r.int(1, 3), max_players: r.int(2, 8), play_time: r.pick([20, 30, 45, 60, 90, 120, 180]), weight: Math.round(r.float(1, 5) * 100) / 100, box_art: img(r, "games"), bgg_rank: r.int(1, 5000) }),
    sort: [["bgg_rank", "rank", "best ranked"], ["play_time", "play time", "shortest"]], group: [["max_players", "player count"]] },
];

export const EVAL_DOMAINS = new Set(["wines", "airports", "conference talks", "pets for adoption", "kubernetes pods", "sleep log", "election results", "board games"]);

// Noise a backend adds to rows: ids, audit stamps, internal flags, links.
export const NOISE = [
  (r) => ["uuid", uuid(r)], (r) => ["created_at", stamp(r)], (r) => ["updated_at", stamp(r)],
  (r) => ["tenant_id", r.int(1, 9)], (r) => ["etag", hex(r, 16)], (r) => ["version", r.int(1, 40)],
  (r) => ["is_deleted", false], (r) => ["href", link(r, "items")], (r) => ["self_url", link(r, "self")],
  (r) => ["source", r.pick(["import", "api", "manual"])], (r) => ["checksum", hex(r, 32)], (r) => ["revision", r.int(1, 9)],
  (r) => ["meta", { source: r.pick(["sync", "csv", "api"]), region: r.pick(["eu", "us", "jp"]) }],
  (r) => ["_links", { self: { href: link(r, "self") } }], (r) => ["owner_id", r.int(1000, 9999)],
  (r) => ["tags", Array.from({ length: r.int(0, 3) }, () => r.pick(NOUN))], (r) => ["locale", r.pick(["en-US", "ja-JP", "tr-TR"])],
  (r) => ["score_internal", Math.round(r.float(0, 1) * 1000) / 1000], (r) => ["external_ref", `EXT-${r.int(10000, 99999)}`],
];
