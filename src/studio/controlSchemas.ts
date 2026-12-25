import { flag, object, text } from "./protectedOpenapi.js";

export const reportReaders = ["VIEWER", "OPERATOR", "AUDITOR", "OWNER"] as const;
export const document = { type: "object" };
export const rows = (items: object) => ({ type: "array", items });
export const maybe = (schema: object) => ({ anyOf: [schema, { type: "null" }] });
export const choice = (...values: string[]) => ({ ...text, enum: values });
export const id = { ...text, pattern: "\\S" };
export const digest = { ...text, minLength: 64, maxLength: 64 };
export const paths = { path: text, sigPath: text };
export const signature = object({ ...paths, valid: flag, reason: maybe(text), signatureExists: flag });
export const docs = rows(document);
export const invalid = { "400": { description: "Check the requested inputs." } };
export const locked = { ...invalid, "409": { description: "Unlock the vault before continuing." } };
export const snapshotWarning = { warning: object({ code: text }) };
