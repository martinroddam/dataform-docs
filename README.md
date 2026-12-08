# dataform-docs

Publish YAML table docs from Dataform into a central BigQuery metadata table.

Put a sidecar `*.docs.js` file next to each `.sqlx`. Its YAML (summary, caveats,
example queries, lineage links, ...) is parsed at compile time and upserted into
`<defaultProject>.meta.table_docs` as part of a normal Dataform run.

## Install

In your Dataform project's `package.json`:

```json
"dependencies": {
  "@dataform/core": "3.1.5",
  "dataform-docs": "https://github.com/martinroddam/dataform-docs/archive/refs/tags/v0.2.0.tar.gz"
}
```

Then install packages (`dataform install`, or the Install packages button in the UI).

## Use

`definitions/marts/dim_customer.docs.js` (beside `dim_customer.sqlx`):

```js
require("dataform-docs").register("dim_customer", `
summary: One row per customer
caveats:
  - Excludes test accounts
example_queries:
  - name: live customers
    sql: select count(*) from {{table}} where service_status = 'Live'
`, ["docs"]);
```

- `{{table}}` in an `example_queries[].sql` is replaced with the documented table's fully qualified, backticked name (for example `` `my-project.marts.dim_customer` ``), resolved per environment. It saves escaping backticks in the template literal. Other tables in a query must still be written out (and their backticks escaped as `` \` ``).
- First argument: the Dataform action name of the table. It must resolve, so a typo fails compile.
- Last argument: tags for the docs operation. Use the same tags as the table if a tag run should refresh the docs too.

## Output

`<defaultProject>.meta.table_docs`:

| column | type | note |
| --- | --- | --- |
| `project_id` | STRING | resolved project of the documented table |
| `dataset_id` | STRING | resolved dataset (honours schema overrides and suffixes) |
| `table_name` | STRING | resolved table name |
| `docs_json` | STRING | the parsed YAML as JSON |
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

## Notes

- Dataform's compile sandbox cannot read files, so the YAML lives inside the `.docs.js` file as a template string.
- Each docs operation creates the schema and table if missing, so tag-only runs work on a fresh project.
- The `meta` dataset name is fixed for now.
- Rows for deleted tables are not removed.
- Many sidecars merging into one table in a single run may queue on BigQuery DML.
- Existing tables created with an older schema need dropping or altering; `create table if not exists` will not add columns.
- Project IDs containing dots (domain-scoped) are not supported.

Status: proof of concept. No CI or tests yet.
