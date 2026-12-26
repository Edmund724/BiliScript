import { readPageBody } from "./page-body.js";

export default {
  origin: location.protocol === "file:" ? "file:" : location.origin,
  body: readPageBody(document)
};
