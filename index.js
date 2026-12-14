/**
 * dataform-docs
 *
 * Publishes hand-written table docs to <project>.<dataset>.table_docs as part
 * of a normal Dataform run. Each documented table gets one operation,
 * docs_<table>, that upserts a row keyed by project_id / dataset_id / table_name.
 *
 * Usual layout: a <table>.docs.yaml beside each <table>.sqlx, and one _docs.js
 * per folder:
 *
 *   require("dataform-docs").registerAll("definitions/marts", ["dim_customer", "dim_product"]);
 *
 * In `example_queries[].sql`, `{{table}}` is replaced with the documented
 * table's fully qualified, backticked name (project.dataset.table).
 *
 * Settings, as `vars` in workflow_settings.yaml (all optional):
 *   dataform_docs_project         project for table_docs (default: defaultProject)
 *   dataform_docs_dataset         dataset for table_docs (default: meta)
 *   dataform_docs_create_dataset  "true" to create the dataset if missing
 *                                 (default: false; needs bigquery.datasets.create,
 *                                 so usually the dataset is made by Terraform)
 *
 * `operate` and `dataform` are Dataform globals: they are available when these
 * functions are called from a definitions/ file.
 */
const yaml = require("js-yaml");
const { validate } = require("./validate");

const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const vars = () => (dataform.projectConfig && dataform.projectConfig.vars) || {};
const project = () => vars().dataform_docs_project || dataform.projectConfig.defaultDatabase;
const dataset = () => vars().dataform_docs_dataset || "meta";
const createDataset = () => String(vars().dataform_docs_create_dataset || "").toLowerCase() === "true";
const tbl = () => "`" + project() + "." + dataset() + ".table_docs`";

// Dataform parses a required .yaml file with js-yaml's default schema, which
// turns `2027-06-01` into a Date; JSON then makes it "2027-06-01T00:00:00.000Z".
// Turn those back into plain dates.
const MIDNIGHT = /^(\d{4}-\d{2}-\d{2})T00:00:00\.000Z$/;
function normaliseDates(v) {
  if (typeof v === "string") {
    const m = MIDNIGHT.exec(v);
    return m ? m[1] : v;
  }
  if (Array.isArray(v)) return v.map(normaliseDates);
  if (v !== null && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, normaliseDates(x)]));
  }
  return v;
}

// Tags of the documented table, read from Dataform's session. This uses
// Dataform internals (session.actions, action.proto), not public API.
function tableTags(table, dataset) {
  const actions = typeof dataform !== "undefined" && dataform.actions;
  if (!Array.isArray(actions)) {
    throw new Error(`dataform-docs: cannot read the tags of "${table}" from this Dataform version; pass tags explicitly`);
  }
  const name = table.split(".").pop();
  let found = actions.filter((a) => a && a.proto && a.proto.target && a.proto.target.name === name);
  if (found.length > 1) found = found.filter((a) => a.proto.target.schema === dataset);
  if (found.length !== 1) {
    throw new Error(`dataform-docs: found ${found.length} actions named "${name}" when reading tags; pass tags explicitly`);
  }
  return found[0].proto.tags || [];
}

/**
 * Document one table.
 *
 * @param {string} table          Dataform action name of the documented table.
 * @param {string|object} docs    YAML text, or an already-parsed object such as
 *                                require("./x.docs.yaml").asJson.
 * @param {string[]} [tags]       Tags for the docs operation. Omit to copy the
 *                                table's own tags, so a tag run refreshes both.
 * @returns {object}              The validated docs.
 */
function register(table, docs, tags) {
  let parsed;
  if (typeof docs === "string") {
    // CORE_SCHEMA keeps dates such as `sunset: 2027-06-01` as strings.
    try {
      parsed = yaml.load(docs, { schema: yaml.CORE_SCHEMA });
    } catch (e) {
      throw new Error(`dataform-docs: invalid YAML for "${table}": ${e.message}`);
    }
  } else {
    parsed = normaliseDates(docs);
  }

  const errors = validate(parsed);
  if (errors.length) {
    throw new Error(`dataform-docs: invalid docs for "${table}":\n  - ${errors.join("\n  - ")}`);
  }

  // The docs JSON goes in the operation description so CI checks can read it
  // from `dataform compile --json` (operations[].actionDescriptor.description).
  const op = operate(`docs_${table}`, {
    hasOutput: false,
    tags: tags || [],
    description: JSON.stringify(parsed),
  });

  op.queries((ctx) => {
    // Resolves to `project.dataset.table`, honouring schema/suffix overrides.
    const resolved = ctx.resolve(table);
    const [p, d, t] = resolved.replace(/`/g, "").split(".");

    // Runs once every file has loaded, so the table's action exists by now.
    if (tags === undefined) {
      if (!op.proto) {
        throw new Error(`dataform-docs: cannot set tags for "docs_${table}" in this Dataform version; pass tags explicitly`);
      }
      op.proto.tags = tableTags(table, d);
    }

    // Copy the docs and replace {{table}} in example queries with the
    // fully qualified, backticked name of the documented table.
    const out = JSON.parse(JSON.stringify(parsed));
    if (Array.isArray(out.example_queries)) {
      out.example_queries.forEach((q) => {
        if (q && typeof q.sql === "string") {
          q.sql = q.sql.split("{{table}}").join(resolved);
        }
      });
    }

    return [
      // Creating a dataset needs bigquery.datasets.create on the project, which
      // the Dataform service account often lacks: off unless asked for.
      ...(createDataset() ? [`create schema if not exists \`${project()}.${dataset()}\``] : []),
      `create table if not exists ${tbl()} (
         project_id string, dataset_id string, table_name string,
         docs_json json, updated_at timestamp)`,
      `merge ${tbl()} t
       using (select '${esc(p)}' as project_id, '${esc(d)}' as dataset_id,
                     '${esc(t)}' as table_name,
                     parse_json('${esc(JSON.stringify(out))}') as docs_json) s
       on t.project_id = s.project_id and t.dataset_id = s.dataset_id
          and t.table_name = s.table_name
       when matched then update set docs_json = s.docs_json, updated_at = current_timestamp()
       when not matched then insert (project_id, dataset_id, table_name, docs_json, updated_at)
         values (s.project_id, s.dataset_id, s.table_name, s.docs_json, current_timestamp())`,
    ];
  });

  return parsed;
}

/**
 * Document several tables in one folder. Each name loads
 * <folder>/<name>.docs.yaml.
 *
 * The folder is a path from the repository root, such as "definitions/marts".
 * Files are loaded the way @dataform/core loads files named in actions.yaml:
 * by repo-root path. Relative "./" requires work in the Dataform CLI but not in
 * the Dataform web service.
 *
 * @param {string} folder     Repo-root path of the folder holding the YAML files.
 * @param {string[]} names    Dataform action names of the documented tables.
 * @param {string[]} [tags]   Optional tags for every docs operation. Omit to
 *                            copy each table's own tags.
 */
function registerAll(folder, names, tags) {
  if (typeof folder !== "string" || folder.trim() === "") {
    throw new Error('dataform-docs: registerAll needs the folder path from the repo root: registerAll("definitions/marts", ["table"])');
  }
  if (!Array.isArray(names)) {
    throw new Error("dataform-docs: registerAll needs a list of table names");
  }
  const dir = folder.trim().replace(/^\.\//, "").replace(/\/+$/, "");
  names.forEach((name) => {
    const path = `${dir}/${name}.docs.yaml`;
    let docs;
    try {
      docs = require(path).asJson;
    } catch (e) {
      throw new Error(`dataform-docs: cannot load ${path} for "${name}": ${e.message}`);
    }
    register(name, docs, tags);
  });
}

module.exports = { register, registerAll };
