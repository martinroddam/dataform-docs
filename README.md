# dataform-docs

Publish YAML table docs from Dataform into a central BigQuery metadata table.

Put a `<table>.docs.yaml` file next to each `.sqlx` and register a folder's
tables in one `_docs.js`. The YAML (documentation, retention, example queries,
links, ...) is validated at compile time and upserted into
`<defaultProject>.meta.table_docs` (configurable) as part of a normal Dataform run. The schema
is in [docs/schema.md](docs/schema.md) and [docs.schema.json](docs.schema.json).

## Install

In your Dataform project's `package.json`:

```json
"dependencies": {
  "@dataform/core": "3.1.5",
  "dataform-docs": "https://github.com/martinroddam/dataform-docs/archive/refs/tags/v0.5.0.tar.gz"
}
```

Then install packages (`dataform install`, or the Install packages button in the UI).

## Use

```
definitions/marts/
  dim_customer.sqlx
  dim_customer.docs.yaml
  dim_product.sqlx
  dim_product.docs.yaml
  _docs.js
```

`dim_customer.docs.yaml`:

```yaml
schema_version: 1
documentation: |
  One row per customer. Excludes test accounts.
example_queries:
  - name: live customers
    sql: select count(*) from {{table}} where service_status = 'Live'
```

`_docs.js`, one per folder:

```js
require("dataform-docs").registerAll("definitions/marts", ["dim_customer", "dim_product"]);
```

- The first argument is the folder's path from the repo root. Each name is a Dataform action name and loads `<folder>/<name>.docs.yaml`. Paths from the repo root are how `@dataform/core` loads files named in `actions.yaml`; relative `./` paths work in the Dataform CLI but not in the Dataform web service. If you move the folder, update the path: compile fails until you do.
- Adding a table: write its `.docs.yaml` and add its name to the folder's list. A listed name with no YAML file, or whose table does not exist, fails compile. A YAML file nobody lists is ignored, so a planned CI check flags unregistered `*.docs.yaml` files.
- Tags: each docs operation copies its table's tags, so a tag run refreshes the table and its docs. This reads Dataform internals; if a Dataform upgrade breaks it, compile fails with a message, and you can pass tags explicitly: `registerAll("definitions/marts", [...], ["daily"])`.
- `{{table}}` in `example_queries[].sql` is replaced with the documented table's fully qualified, backticked name (for example `` `my-project.marts.dim_customer` ``), resolved per environment. Write other tables out in full.
- Quote dates if you can (`sunset: "2027-06-01"`). Dataform's YAML parser turns unquoted dates into timestamps; the package converts them back, but cannot catch an impossible date like `2027-02-30`, which becomes `2027-03-02`.

`register(table, docs, tags?)` documents one table. `docs` is YAML text or a parsed object, so the earlier template-string form still works:

```js
require("dataform-docs").register("dim_customer", `
schema_version: 1
documentation: One row per customer.
`);
```

## IDE validation

`docs.schema.json` is a standard JSON Schema (draft-07). With the Red Hat YAML extension in VS Code, add to `.vscode/settings.json` in the Dataform repo:

```json
{
  "yaml.schemas": {
    "./node_modules/dataform-docs/docs.schema.json": "**/*.docs.yaml"
  }
}
```

That needs `npm install` run locally. Alternatively point at the tagged file on GitHub, for example `https://raw.githubusercontent.com/martinroddam/dataform-docs/v0.5.0/docs.schema.json` (needs the repo to be readable without auth).

The Dataform web editor does not use the schema; there, errors show at compile.

## Validation at compile

`register()` checks every sidecar against the same `docs.schema.json`. Invalid YAML, unknown keys, missing required keys and bad values fail compile, in the Dataform UI and the CLI, with every problem listed:

```
dataform-docs: invalid docs for "dim_customer":
  - exmaple_queries: unknown key (allowed: schema_version, documentation, ...)
  - documentation: required
  - deprecation.sunset: must be a date as YYYY-MM-DD
```

The validator in `validate.js` covers only the JSON Schema keywords `docs.schema.json` uses. If you add a keyword to the schema, add it there too.

The parsed docs are also set as the docs operation's `description`, so CI checks can read them from `dataform compile --json` at `operations[].actionDescriptor.description`.

## Settings

Optional `vars` in `workflow_settings.yaml`:

```yaml
vars:
  dataform_docs_project: my-gcp-project        # default: defaultProject
  dataform_docs_dataset: meta               # default: meta
  dataform_docs_create_dataset: "false"     # default: false
```

Vars can be overridden per release configuration, so dev and prod can write to different places.

By default the package does **not** create the dataset. `create schema` needs `bigquery.datasets.create` on the whole project, which the Dataform service account often does not have, and the run fails with `Access Denied ... bigquery.datasets.create`. Create the dataset once, for example with Terraform, or set `dataform_docs_create_dataset: "true"` if the service account is allowed to create datasets.

Each docs operation still runs `create table if not exists`, so the service account needs to be able to create and write tables in the dataset (`roles/bigquery.dataEditor` on the dataset is enough).

## Terraform

One dataset per project the docs are published to, in the same location as `defaultLocation`, plus write access for the service account Dataform runs as (the default Dataform service agent, or the custom service account set on your release and workflow configurations):

```hcl
resource "google_bigquery_dataset" "meta" {
  project     = "my-gcp-project"
  dataset_id  = "meta"
  location    = "EU"
  description = "Table docs published by dataform-docs"
}

resource "google_bigquery_dataset_iam_member" "dataform_docs_writer" {
  project    = google_bigquery_dataset.meta.project
  dataset_id = google_bigquery_dataset.meta.dataset_id
  role       = "roles/bigquery.dataEditor"
  member     = "serviceAccount:<dataform-service-account-email>"
}
```

Optionally let Terraform own the table too. The docs operation's `create table if not exists` then does nothing. Keep the schema in step with the package:

```hcl
resource "google_bigquery_table" "table_docs" {
  project             = google_bigquery_dataset.meta.project
  dataset_id          = google_bigquery_dataset.meta.dataset_id
  table_id            = "table_docs"
  deletion_protection = true
  schema = jsonencode([
    { name = "project_id", type = "STRING" },
    { name = "dataset_id", type = "STRING" },
    { name = "table_name", type = "STRING" },
    { name = "docs_json",  type = "JSON" },
    { name = "updated_at", type = "TIMESTAMP" },
  ])
}
```

## Output

`<project>.<dataset>.table_docs`, by default `<defaultProject>.meta.table_docs`:

| column | type | note |
| --- | --- | --- |
| `project_id` | STRING | resolved project of the documented table |
| `dataset_id` | STRING | resolved dataset (honours schema overrides and suffixes) |
| `table_name` | STRING | resolved table name |
| `docs_json` | JSON | the docs, with `{{table}}` resolved |
| `updated_at` | TIMESTAMP | last upsert |

Join to `INFORMATION_SCHEMA`:

```sql
select d.*, t.creation_time
from `my-project.meta.table_docs` d
join `my-project.region-eu.INFORMATION_SCHEMA.TABLES` t
  on t.table_catalog = d.project_id
 and t.table_schema  = d.dataset_id
 and t.table_name    = d.table_name
```

Read fields with dot notation. `lax_string` turns a JSON value into a STRING (NULL if missing):

```sql
select
  d.project_id, d.dataset_id, d.table_name,
  lax_string(d.docs_json.documentation)        as documentation,
  lax_string(d.docs_json.deprecation.sunset)   as sunset,
  lax_int64(d.docs_json.retention.period_days) as retention_days
from `my-project.meta.table_docs` d
```

One row per example query:

```sql
select
  d.table_name,
  lax_string(q.name) as query_name,
  lax_string(q.sql)  as query_sql
from `my-project.meta.table_docs` d,
  unnest(json_query_array(d.docs_json.example_queries)) q
```

JSON values cannot be grouped, sorted or compared directly: extract a scalar first.

### Upgrading from 0.4.x or earlier

`docs_json` was STRING before 0.5.0. `create table if not exists` does not change an existing table, so the next run fails on a type mismatch until the table is migrated. Either drop the table and let the next run recreate it, or convert it in place:

```sql
create or replace table `my-project.meta.table_docs` as
select * replace (parse_json(docs_json) as docs_json)
from `my-project.meta.table_docs`
```

If Terraform owns the table, change the column type there instead.

## Notes

- Dataform's compile sandbox cannot read files, but it can `require` a `.yaml` file by its path from the repo root (it exposes the parsed content as `asJson`). That is why each folder needs a `_docs.js` listing its tables: the package cannot find the files by itself.
- Each docs operation creates the table if missing (and the dataset, if `dataform_docs_create_dataset` is `"true"`), so tag-only runs work once the dataset exists.
- Rows for deleted tables are not removed.
- Many sidecars merging into one table in a single run may queue on BigQuery DML.
- Existing tables created with an older schema need dropping or altering; `create table if not exists` will not add columns.
- Project IDs containing dots (domain-scoped) are not supported.

Status: proof of concept. No CI or tests yet.
