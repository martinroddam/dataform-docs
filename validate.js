/**
 * Compile-time validation of a parsed sidecar (layer 1 in docs/schema.md).
 *
 * docs.schema.json is the single source of the rules: IDEs use it to check
 * *.docs.yaml as you type, and this file applies it at compile time.
 *
 * This is a small interpreter for the subset of JSON Schema (draft-07) that
 * docs.schema.json uses, plus the `errorMessage` keyword for friendlier
 * messages. It avoids ajv, which generates code at run time and adds a
 * dependency to every Dataform project.
 *
 * Supported: type, enum, const, minLength, minimum, pattern, format: date,
 * items, minItems, properties, required, additionalProperties, allOf,
 * if/then/else, not.
 *
 * validate(docs) returns a list of error strings; empty means valid.
 */
const schema = require("./docs.schema.json");

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

const TYPES = {
  object: isObj,
  array: Array.isArray,
  string: (v) => typeof v === "string",
  integer: Number.isInteger,
  number: (v) => typeof v === "number",
  boolean: (v) => typeof v === "boolean",
};

const isDate = (v) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !isNaN(Date.parse(v + "T00:00:00Z")) &&
  new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;

const join = (path, key) => (path ? `${path}.${key}` : key);
const label = (path) => path || "(root)";

function check(s, v, path) {
  if (s === true || s === undefined) return [];
  if (s === false) return [`${label(path)}: not allowed`];

  const errs = [];
  const err = (msg, p = path) => errs.push(`${label(p)}: ${msg}`);

  // Keywords on this value itself. errorMessage replaces these.
  const own = [];
  const ownErr = (msg) => own.push(`${label(path)}: ${msg}`);
  if (s.type && !TYPES[s.type](v)) ownErr(`must be ${/^[aeiou]/.test(s.type) ? "an" : "a"} ${s.type}`);
  else {
    if (s.enum && !s.enum.includes(v)) ownErr(`must be one of ${s.enum.join(", ")}`);
    if ("const" in s && v !== s.const) ownErr(`must be ${s.const}`);
    if (typeof v === "string") {
      if (s.minLength != null && v.trim().length < s.minLength) ownErr("must not be empty");
      if (s.pattern && !new RegExp(s.pattern).test(v)) ownErr(`must match ${s.pattern}`);
      if (s.format === "date" && !isDate(v)) ownErr("must be a date as YYYY-MM-DD");
    }
    if (typeof v === "number" && s.minimum != null && v < s.minimum) ownErr(`must be at least ${s.minimum}`);
    if (Array.isArray(v)) {
      if (s.minItems != null && v.length < s.minItems) ownErr(`must have at least ${s.minItems} item(s)`);
      if (s.items) v.forEach((x, i) => own.push(...check(s.items, x, `${path}[${i}]`)));
    }
    if (s.not && check(s.not, v, path).length === 0) ownErr("not allowed");
  }
  if (own.length) {
    if (s.errorMessage) err(s.errorMessage);
    else errs.push(...own);
  }

  // Object keywords: reported per key, never replaced by errorMessage.
  if (isObj(v)) {
    const props = s.properties || {};
    (s.required || []).forEach((k) => {
      if (!(k in v)) err("required", join(path, k));
    });
    Object.keys(v).forEach((k) => {
      if (k in props) errs.push(...check(props[k], v[k], join(path, k)));
      else if (s.additionalProperties === false) {
        err(`unknown key (allowed: ${Object.keys(props).join(", ")})`, join(path, k));
      } else if (isObj(s.additionalProperties)) {
        errs.push(...check(s.additionalProperties, v[k], join(path, k)));
      }
    });
  }

  (s.allOf || []).forEach((sub) => errs.push(...check(sub, v, path)));

  if (s.if) {
    const branch = check(s.if, v, path).length === 0 ? s.then : s.else;
    if (branch) errs.push(...check(branch, v, path));
  }

  return errs;
}

function validate(docs) {
  return check(schema, docs, "");
}

module.exports = { validate, schema };
