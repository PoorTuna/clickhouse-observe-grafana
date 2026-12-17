# KQL search bar: Kibana interactions vs ours

Observed on Kibana 9.5.6 (Discover, data view `spec_logs`, Playwright, scripts in
`C:\Users\Ariel\co-wt\r12-kql-scripts\p2.js..p5.js`, screenshots in
`C:\Users\Ariel\kibana-compare\round12-kql\`). "Ours" = this build (R12-KQL).
Legend: = same, FIXED = was different, fixed in R12-KQL, KEEP = intentional difference.

**Headline: Kibana 9.5.6 does auto-pair `(`, `[`, `{` and `"`** (typing `(` gives `()` with the
caret inside; the earlier assumption that it does not was wrong). We pair the same set.

## Suggestions

| Case | Kibana | Ours | Match |
|---|---|---|---|
| Empty bar | every field, no cap (26 rows, scrolls), underscore fields first; then recent searches | every field (cap removed, list scrolls), data-view order; then recent searches | = (field order is the data view's) |
| `not` / `and` / `or` keyword suggestion at a field spot | never offered (`no` lists only `_ignored`) | removed | FIXED |
| Field prefix `Serv` | prefix matches first, then substring, alphabetical | same ranking (`rankFields`) | = |
| After `field ` (space) | the field itself, operators, then `and` `or` | operators, then `and` `or` (no repeat of the field) | = except the repeated field row (KEEP) |
| Operator order, number/date field | `:` `<=` `>=` `<` `>` `:*` | same | FIXED |
| Operator list, string field | `:` `:*` | same | = |
| After `field:` / `field: ` / `field : ` | values, quoted, up to 10 (terms agg), ~250 ms after the keystroke | values, quoted, ~250 ms debounce | = |
| Number / date field values | none | numeric values, unquoted | KEEP (superset) |
| Value prefix `pay`, `"pay` | case-sensitive prefix match (`E` finds nothing for `error`) | case-insensitive substring | KEEP (superset) |
| Accept a value | replaces the typed prefix and any auto-closing quote, inserts `"v" `, caret at end, list shows and/or | same | = |
| Complete value + space | and/or (after an unquoted value the value row stays too) | and/or | = (the lingering value row is not copied) |
| Stray word after a value (`a:b c`) | nothing | nothing | FIXED (was fields) |
| `field:(` / after `and` `or` `not` inside the parens | values of that field; `payments ` then and/or | same | = |
| `(` / after `not ` / after `and ` | all fields | all fields | = (cap removed, FIXED) |
| `field:[` / `field:{` | nothing | nothing | = |
| Bare phrase `"pay` | fields matching `pay` | fields matching | = |
| Unknown `foo:`, wildcards, `Serv*:` | nothing | nothing | = |
| Map keys (`LogAttributes.`, `ResourceAttributes.cloud.region:`) | flat fields `Container.key`, listed like any field; values for them | container `Container.` then drilldown list of keys | KEEP (maps are one column here) |
| Caret mid-word `Serv\|iceName:payments` | no list | list for the word, replaces the whole word | KEEP (superset) |
| Recent searches | after the suggestions, newest first, de-duplicated, matched by substring of the whole typed text, all on an empty bar; accepting fills the bar, caret at end, list closed, does not run it | same (localStorage, 50 kept, 10 shown) | FIXED (was missing) |

## Keyboard / mouse

| Case | Kibana | Ours | Match |
|---|---|---|---|
| Enter, nothing highlighted, list open | submits, list closes | same | = |
| ArrowDown, then Enter | accepts the row | same | = |
| Enter right after typing, before async values arrive | accepts whatever row is shown (stale list) / never waits | same; the e2e spec waits for the row | = (spec fixed) |
| Tab | does not accept: closes the list, focus moves on | same | FIXED (we accepted) |
| ArrowDown past the last row | wraps to the first | wraps | FIXED (clamped) |
| ArrowUp on the first row | wraps to the last | wraps | FIXED |
| ArrowUp with nothing highlighted | not handled by the list: caret goes to the start | same | FIXED |
| Esc | closes the list | same | = |
| ArrowDown on a closed list | nothing | nothing | FIXED (we reopened) |
| Typing after Esc, click, Left/Right/Home/End | reopens for the caret position | same | = |
| Click a row | accepts like Enter | same | = |
| Click outside | closes | closes (150 ms) | = |
| Submit with list open | submits, closes | same | = |
| Debounce | values appear ~250 ms after the last key (241-272 ms measured) | 250 ms debounce | = |

## Pairing

| Case | Kibana | Ours | Match |
|---|---|---|---|
| `(` `[` `{` | pairs, caret inside, even right before a word (`()abc`) | same | FIXED (`{` missing; no pairing before a word) |
| `"` | pairs after space, `(`, `:`; not after a word character, not before a word | same | = |
| Closer typed over an existing one | steps over | same | = |
| Backspace in an empty pair | removes both | same | = |
| Selection + opener | wraps, selection kept | same | = |
| Paste / programmatic insert | no pairing, no list | same | = |
| Pair inside a pair (`((`) | `(())`, caret in the middle | same | = |

Known Kibana quirks not copied: accepting a mid-value suggestion leaves a doubled space; the
`field ` list repeats the field itself.
