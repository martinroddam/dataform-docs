/**
 * dataform-docs
 *
 * register(table, yamlText, tags) parses YAML docs at compile time and creates
 * one Dataform operation that upserts a row into <defaultProject>.meta.table_docs
 * at run time, keyed by project_id / dataset_id / table_name.
 *
 * In `example_queries[].sql`, `{{table}}` is replaced with the documented
 * table's fully qualified, backticked name (project.dataset.table).
 *
 * `operate` and `dataform` are Dataform globals: they are available when the
 * function is called from a definitions/ file.
 */
const yaml = require("js-yaml");

const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const project = () => dataform.projectConfig.defaultDatabase; // = defaultProject
const tbl = () => "`" + project() + ".meta.table_docs`";

/**
 * @param {string} table     Dataform action name of the documented table.
 * @param {string} yamlText  YAML docs for the table.
 * @param {string[]} tags    Tags for the docs operation (match the table's tags
 *                           so a tag run refreshes both).
 * @returns {object}         The parsed YAML.
 */
function register(table, yamlText, tags = []) {
  const parsed = yaml.load(yamlText);

  operate(`docs_${table}`, { hasOutput: false, tags }).queries((ctx) => {
    // Resolves to `project.dataset.table`, honouring schema/suffix overrides.
    const resolved = ctx.resolve(table);
    const [p, d, t] = resolved.replace(/`/g, "").split(".");

    // Copy the docs and replace {{table}} in example queries with the
    // fully qualified, backticked name of the documented table.
    const docs = JSON.parse(JSON.stringify(parsed));
    if (docs && Array.isArray(docs.example_queries)) {
      docs.example_queries.forEach((q) => {
        if (q && typeof q.sql === "string") {
          q.sql = q.sql.split("{{table}}").join(resolved);
        }
      });
    }

    return [
      `create schema if not exists \`${project()}.meta\``,
      `create table if not exists ${tbl()} (
         project_id string, dataset_id string, table_name string,
         docs_json string, updated_at timestamp)`,
      `merge ${tbl()} t
       using (select '${esc(p)}' as project_id, '${esc(d)}' as dataset_id,
                     '${esc(t)}' as table_name,
                     '${esc(JSON.stringify(docs))}' as docs_json) s
       on t.project_id = s.project_id and t.dataset_id = s.dataset_id
          and t.table_name = s.table_name
       when matched then update set docs_json = s.docs_json, updated_at = current_timestamp()
       when not matched then insert (project_id, dataset_id, table_name, docs_json, updated_at)
         values (s.project_id, s.dataset_id, s.table_name, s.docs_json, current_timestamp())`,
    ];
  });

  return parsed;
}

module.exports = { register };
