# Table docs schema, label convention and checks (draft)

Status: draft for the PoC. From v0.3.0, sidecars are `<table>.docs.yaml` files and layer 1 checks (compile time) are enforced against `docs.schema.json`. Layers 2 and 3 (CI) are not built yet.

## Principle

Only curate by hand what the best-in-class catalogs (DataHub, OpenMetadata, ODCS) treat as human judgement: descriptions, ownership, tier/certification, domain, lifecycle status, classification, retention, SLA terms, links, example queries, and custom properties. Everything the system can observe is derived, never written by hand: schema, lineage, keys/grain, joins, quality results, usage, freshness, partitioning, size, change history.

Anything that fits Dataform config goes there, so it shows in the BigQuery UI and cannot drift: `description`, per-column `columns`, `bigquery.labels`, column policy tags, expiration and partitioning options.

## Where each field lives

### Curated: native config

| Field | Home | Notes |
| --- | --- | --- |
| Summary | `description` | One or two sentences |
| Column docs | `columns: {}` | Includes units, timezone, currency, FK hints ("join to dim_date.date_key") |
| Column sensitivity | `columns.<col>.bigqueryPolicyTags` | Policy tags drive column-level access |
| Domain | label `domain` | e.g. `common` |
| Owner team | label `data_owner` | Team slug. Contact details live in a team registry, not per table |
| Layer | label `stage` | `bronze`, `silver`, `gold` |
| Tier | label `tier` | Criticality slug, e.g. `tier_1` |
| Status | label `status` | `draft`, `active`, `deprecated` |
| Certification | label `certified` | `true` / `false` |
| Classification | label `classification` | `public`, `internal`, `confidential` |
| Contains PII | label `contains_pii` | `true` / `false` |
| Refresh cadence | label `refresh` | `daily`, `weekly`, `monthly`, `adhoc` |

Labels set in config are reapplied on every run, including incremental runs that do not rebuild the table (confirmed).

### Curated: sidecar (the only hand-written long-form content)

`documentation`, `sla`, `retention`, `links`, `example_queries`, `deprecation`, `custom`. See below.

### Derived: never hand-written

| Field | Source |
| --- | --- |
| Grain / unique key | Incremental `uniqueKey`, otherwise `assertions.uniqueKey` / `assertions.uniqueKeys` |
| Joins | Column descriptions, BigQuery PK/FK constraints (NOT ENFORCED) where used |
| Lineage | `ref()` and BigQuery lineage |
| Quality checks and results | Dataform assertions |
| Partitioning, clustering, size, freshness | Table config and BigQuery metadata |
| Change history, last modified, reviewer | Git |
| Usage | BigQuery job history |

Grain: a unique key is the grain stated precisely ("one row per `customer_id`, `date_key`"), and the assertion proves it on every run, so no hand-written `grain` field. Incremental `uniqueKey` appears in the compiled graph as `uniqueKey`. `assertions.uniqueKey` appears only as a generated assertion (`<table>_assertions_uniqueKey_0`), so the checker reads the columns from that assertion's query. For SCD2 tables the key includes the validity column, which is correct.

## Label rules (BigQuery)

Check against current BigQuery documentation before relying on these.

- Keys and values: lowercase letters, digits, underscores and dashes (international characters are allowed).
- Max 63 characters each; keys start with a letter; max 64 labels per table.
- Table-level only (no column labels).
- Visible to anyone who can see table metadata. Nothing sensitive.

Values that do not fit and must go in the sidecar: Slack channels (`#x`), emails, URLs, `dataset.table` references, cron expressions, durations with units, free text, lists, anything with uppercase or spaces.

Standard keys, used with these exact names:
`domain`, `data_owner`, `stage`, `tier`, `status`, `certified`, `classification`, `contains_pii`, `refresh`.
(`domain`, `data_owner` and `stage` already exist in `dataform-common`.)

Dataform `tags` are not applied to BigQuery. Use labels for anything that must be visible there.

## Sidecar schema

Each table's sidecar is `<table>.docs.yaml` beside its `.sqlx`, registered by name in the folder's `_docs.js` (`registerAll("definitions/<folder>", [...])`). The machine-readable version of this schema is [`docs.schema.json`](../docs.schema.json), which IDEs use as you type and `register()` uses at compile.

```yaml
schema_version: 1                      # required

documentation: >                       # required, Markdown. Why it exists, who uses it,
  ...                                  # intended and unintended use, permanent caveats.
sla:                                   # contract-style terms that do not fit a label
  detail: updated by 12pm on the 1st
retention:                             # see "Retention"
  period_days: 2555
  element: event_date                  # column the period is measured from (ODCS `element`)
  action: delete                       # delete | anonymise
  anonymise_columns: [email, phone]    # required when action is anonymise
  enforced_by: partition_expiration    # partition_expiration | table_expiration | operation | none
  operation: anonymise_dim_customer    # required when enforced_by is operation
  reason: ...                          # policy or legal basis
links:                                 # external docs, runbooks, dashboards, contract
  runbook: https://...
  dashboard: https://...
example_queries:
  - name: ...
    sql: select ... from {{table}}
deprecation:                           # required when, and only when, status is deprecated
  replaced_by: project.dataset.table
  sunset: 2027-06-01
  reason: ...
custom: {}                             # anything without a home
```

Required: `schema_version` and `documentation`. Everything else optional, subject to the cross-field rules in "Checks".

## Retention

The sidecar records the retention policy: how long, measured from what, and whether data is deleted or anonymised. How the policy is carried out is out of scope for this package:

- **delete** is usually enforced natively with partition or table expiration. The checker only verifies that the table's config matches `period_days`.
- **anonymise** is carried out by a mechanism owned elsewhere. The sidecar names it (`enforced_by: operation`, `operation: <action>`) and the checker only verifies that the operation exists.

Decided: `register()` does not generate the anonymisation operation.

Relation to ODCS: ODCS models retention as an SLA property with `value`, `unit` and `element`. `element` uses the ODCS name. `period_days` maps to `value` + `unit: d`; it stays in days to avoid unit ambiguity and to compare directly with BigQuery expiration settings. `action`, `anonymise_columns`, `enforced_by`, `operation` and `reason` have no ODCS equivalent.

## Deliberately not in the sidecar

| Previously proposed | Why it was removed |
| --- | --- |
| `grain` | Derived from `uniqueKey` / `assertions.uniqueKey` |
| `glossary_terms` | No glossary to validate against, so they become free-text tags that overlap the `domain` label and `documentation`. Glossaries matter most at column level, which belongs in a glossary tool or column descriptions, not a table-level sidecar |
| `joins_to`, `related` | Derived from column descriptions, FK constraints and lineage |
| `source_systems` | Derived from lineage and ingestion config |
| `known_issues` | Operational and short-lived; belongs in incidents or the ticket system |
| `conventions` | Belongs in column descriptions |
| `change_management`, `review` | Derived from git history |
| `access` | Managed in IAM, row and column policies |
| `owner` contact block | Lives with the team entity, not each table |
| `intended_use`, `not_for`, `caveats`, `business_context` | Folded into `documentation` |

## By action type

- **table / view:** the above. Views: note performance caveats in `documentation`.
- **incremental:** describe strategy, lookback or late-arriving data behaviour and the backfill procedure in `documentation`. The unique key is derived.
- **declaration (source):** `documentation` should say where the data comes from and who owns it upstream, since lineage cannot be derived past the declaration.
- **operations / UDF:** document inputs, outputs and side effects in `documentation`.

## Checks

### Where checks run

| Layer | What it can see | What it is for |
| --- | --- | --- |
| 1. Compile, inside `register()` | The sidecar YAML only. Not the table's config or labels | Shape: unknown keys, wrong types, bad enum values. Fails the compile, so it also works in the Dataform UI |
| 2. PR check, GitHub Action, this repo | Compiled graph of the PR and of the base branch, changed files | Cross-field rules, labels vs sidecar, PII, coverage, new dependencies |
| 3. PR check, cross-project | Layer 2 plus BigQuery metadata of upstream projects | Status and deprecation of tables owned by other repos |

**Layer 1 (JSON Schema in `register()`).** A JSON Schema is a machine-readable definition of the sidecar's allowed shape: which keys exist, their types, allowed values and which are required. `register()` checks the parsed YAML against it at compile time. A typo like `exmaple_queries`, `sunset: next year` or `schema_version: 2` fails compilation with a clear message instead of publishing silently into `meta.table_docs`. Unknown keys are an error at every level, and `custom` is the escape hatch. The rules live in `docs.schema.json`, a standard draft-07 JSON Schema. IDEs apply it to `*.docs.yaml` as you type, and `validate.js` applies the same file at compile time. `validate.js` is a small interpreter for the keywords the schema uses rather than `ajv`, which adds a dependency to every Dataform project and generates code at run time. Limitation: Dataform's YAML parser turns unquoted dates into timestamps before the package sees them, so an impossible date such as `2027-02-30` silently becomes `2027-03-02`. The IDE catches it, and quoting dates avoids it.

**Layers 2 and 3 (GitHub Action).** The action runs `dataform compile --json` on the PR head and on the base branch, then runs a checker shipped in this package (`dataform-docs check`). The checker runs outside the Dataform sandbox, so it can read files and call BigQuery. Fields it reads from the compiled graph (verified in the PoC):

- `tables[].bigquery.labels`
- `tables[].actionDescriptor.columns[].bigqueryPolicyTags`
- `tables[].dependencyTargets`, `tables[].uniqueKey`, `tables[].fileName`
- `assertions[].parentAction`
- the docs themselves, if `register()` sets the operation `description` to the docs JSON (verified to appear as `operations[].actionDescriptor.description`)

Layer 3 reads upstream labels from `INFORMATION_SCHEMA.TABLE_OPTIONS` and upstream docs from each upstream repo's `table_docs` (by default `<defaultProject>.meta.table_docs`; the location is set by the `dataform_docs_*` vars). That needs a CI service account with metadata read on upstream projects, via workload identity federation. Keep the BigQuery client out of the package's `dependencies`, because Dataform installs every dependency in the workspace. Use the `bq` CLI in the action or a separate dev dependency.

Severity: **error** blocks merge. **warning** is a PR comment. A PR label `docs-check-override` turns errors into warnings for urgent fixes, and the reason goes in the PR description.

### Per field

Phase: **v1** is necessary, **v2** is useful once v1 is in use.

| Field | Check | Layer | Severity | Phase |
| --- | --- | --- | --- | --- |
| `schema_version` | Present and a known version | 1 | error | v1 |
| `documentation` | Present, non-empty string | 1 | error | v1 |
| `sla` | `detail` is a string | 1 | error | v1 |
| `sla` | Present when label `tier` is `tier_1` | 2 | warning | v2 |
| `retention` | Types and enums; `anonymise_columns` required for `anonymise`; `operation` required for `enforced_by: operation` | 1 | error | v1 |
| `retention` | `enforced_by: partition_expiration` / `table_expiration` matches the table's expiration config and `period_days` | 2 | error | v1 |
| `retention` | `enforced_by: operation` names an operation in the graph; `anonymise_columns` exist in `columns` | 2 | error | v2 |
| `retention` | Present when `contains_pii` is `true` | 2 | warning | v1 |
| `links` | Map of name to `https://` URL | 1 | error | v1 |
| `example_queries` | Each has `name` and `sql` (optional `description`), non-empty | 1 | error | v1 |
| `example_queries` | Dry run each query against BigQuery (free) | 3 | warning | v2, on master after deploy, not on PRs: a PR that renames a column fails dry run against the deployed schema |
| `deprecation` | `replaced_by` and `sunset` (ISO date) present | 1 | error | v1 |
| `deprecation` | Present if and only if label `status` is `deprecated` | 2 | error | v1 |
| `deprecation` | `replaced_by` resolves to a table in the graph or BigQuery | 2/3 | warning | v2 |
| `custom` | Object, no further checks | 1 | error | v1 |
| (whole sidecar) | Registered name resolves to a table | compile (Dataform's `Could not resolve`) | error | done |
| (whole sidecar) | Every `*.docs.yaml` file is listed in its folder's `_docs.js` | 2 | error | v1 |
| (whole sidecar) | Every `stage: gold` table has a sidecar | 2 | error | v1 |

### Labels and config

| Check | Layer | Severity | Phase |
| --- | --- | --- | --- |
| Standard label values are in the allowed set | 2 | error | v1 |
| `stage: gold` tables have `domain`, `data_owner`, `status`, `contains_pii` | 2 | error | v1 |
| `stage: gold` tables declare a unique key (derived grain) | 2 | warning | v1 |
| `certified: true` requires `status: active` and a sidecar | 2 | error | v2 |
| `contains_pii: true` but no column has a policy tag | 2 | warning | v1 |
| A column has a policy tag but `contains_pii` is not `true` | 2 | warning | v1 |
| `classification: public` with `contains_pii: true` | 2 | error | v1 |

### Dependencies across projects

"Upstream" means any table in `dependencyTargets`. For tables in this repo, status comes from the compiled graph. For others it comes from layer 3.

| Situation | Severity | Phase |
| --- | --- | --- |
| PR adds a new dependency on a `deprecated` table | error | v1 |
| PR changes a `.sqlx` or `.js` file whose action depends on a `deprecated` table | error, with `replaced_by` and `sunset` in the message | v1 |
| Repo has any dependency on a `deprecated` table (any PR) | warning, listing each with its sunset | v1 |
| PR adds a dependency on a `draft` table | warning | v1 |
| An `active` table depends on a `draft` table | warning | v2 |
| Upstream table is missing (dropped or renamed) | error at compile, as today, for in-repo refs; warning for declarations | v2 |
| Upstream sunset date has passed | warning, escalated wording | v2 |

"New dependency" is the head graph's `dependencyTargets` minus the base graph's.

### Out of scope

- **Link reachability checks.** Flaky, and most targets sit behind SSO.
- **Quality scoring of `documentation`** (length, LLM review). Reviewers judge prose.
- **Blocking every PR after an upstream sunset.** It punishes the wrong team. The owner of the deprecated table coordinates with consumers, using the warning list.
- **Runtime assertions that fail scheduled runs on deprecated upstreams.** That breaks production for a governance issue. Keep it in CI.
- **Notifying downstream repos when a table is deprecated.** Useful, but it needs a consumer index built from lineage or job history across projects. Revisit once v1 is in use.
- **Checking labels in `register()`.** It cannot see the table's config, and duplicating labels into the sidecar brings back drift.
