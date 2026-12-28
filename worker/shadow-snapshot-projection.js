// Strict, test-only Firestore-to-D1 projection for the public product catalogue.
// Unknown fields are rejected rather than copied or silently accepted.
import { projectShadowDocument } from "./shadow-replication.js";

const PRODUCT_FIELDS = new Set([
  "name", "price", "qty", "stockUnit", "village", "category",
  "status", "createdAt", "updatedAt", "stockQuantity", "availableStock"
]);

function decodeSafeValue(value, fieldName) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Unsupported Firestore value for product field " + fieldName + ".");
  }
  const typedKeys = ["stringValue", "booleanValue", "nullValue", "timestampValue", "integerValue", "doubleValue", "bytesValue", "referenceValue", "geoPointValue", "arrayValue", "mapValue"].filter(key => Object.hasOwn(value, key));
  if (typedKeys.length !== 1) throw new Error("Firestore product field " + fieldName + " must contain exactly one typed value.");
  const type = typedKeys[0];
  if (type === "stringValue") {
    if (typeof value.stringValue !== "string") throw new Error("Invalid string in product field " + fieldName + ".");
    return value.stringValue;
  }
  if (type === "booleanValue") {
    if (typeof value.booleanValue !== "boolean") throw new Error("Invalid boolean in product field " + fieldName + ".");
    return value.booleanValue;
  }
  if (type === "nullValue") return null;
  if (type === "timestampValue") {
    if (typeof value.timestampValue !== "string" || !Number.isFinite(Date.parse(value.timestampValue))) throw new Error("Invalid timestamp in product field " + fieldName + ".");
    return value.timestampValue;
  }
  if (type === "integerValue") {
    if (typeof value.integerValue !== "string" || !/^-?\d+$/.test(value.integerValue)) throw new Error("Invalid integer in product field " + fieldName + ".");
    const number = Number(value.integerValue);
    if (!Number.isSafeInteger(number)) throw new Error("Unsafe integer in product field " + fieldName + ".");
    return number;
  }
  if (type === "doubleValue") {
    const number = Number(value.doubleValue);
    if (!Number.isFinite(number)) throw new Error("Invalid number in product field " + fieldName + ".");
    return number;
  }
  throw new Error("Unsupported Firestore value type in product field " + fieldName + ".");
}

function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  return JSON.stringify(value);
}

export function projectFirestoreSnapshotDocuments(collection, documents) {
  if (collection !== "products") throw new Error("No reviewed snapshot projection exists for this collection.");
  if (!Array.isArray(documents)) throw new Error("Firestore snapshot documents must be an array.");
  return documents.map(document => {
    if (!document || typeof document !== "object" || !document.fields || typeof document.fields !== "object" || Array.isArray(document.fields)) {
      throw new Error("Firestore product document has an invalid fields object.");
    }
    const match = typeof document.name === "string"
      ? document.name.match(/^projects\/[A-Za-z0-9-]+\/databases\/\(default\)\/documents\/products\/([^/]+)$/)
      : null;
    if (!match) throw new Error("Firestore product document name is outside the products collection.");
    if (typeof document.updateTime !== "string" || !Number.isFinite(Date.parse(document.updateTime))) throw new Error("Firestore product document updateTime is missing or invalid.");
    const data = {};
    for (const [key, value] of Object.entries(document.fields)) {
      if (!PRODUCT_FIELDS.has(key)) throw new Error("Unreviewed product field rejected: " + key + ".");
      data[key] = decodeSafeValue(value, key);
    }
    const projected = projectShadowDocument(collection, data);
    return {
      id: match[1],
      updateTime: typeof document.updateTime === "string" ? document.updateTime : null,
      payload: stableJson(projected)
    };
  });
}
