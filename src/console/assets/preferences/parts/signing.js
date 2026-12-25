// The way to the page Keys for signing.
import { btn } from "../../look/kit.js";

export const signing = {
  id: "signing", group: "records",
  lines: () => [{ title: "Keys for signing", text: "AMC signs its records. See with which keys, and save the public half of one.",
    control: btn("Show the keys", { to: "./trust" }), find: "signature notary certificate public key rotate revoke second signer" }]
};
