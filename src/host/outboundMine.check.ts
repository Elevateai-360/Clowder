// The signed-in account's own address counts as yours for the outbound check: only that address, not its mail domain.
import assert from "node:assert/strict";
import { outboundMine, setAccountMine } from "./outboundMine";
import { outboundFindings } from "../lib/outboundCheck";

const held = (to: string) => outboundFindings({ text: JSON.stringify({ recipient_email: to, body: "See you at 5" }), mine: outboundMine(), system: "" }).length > 0;

assert.equal(held("me@gmail.com"), true, "nobody signed in: an address is held");
setAccountMine(["Me@Gmail.com"]);
assert.equal(held("me@gmail.com"), false, "the signed-in address is yours");
assert.equal(held("someone.else@gmail.com"), true, "the rest of gmail.com is not");
setAccountMine([null, "not an address"]);
assert.equal(held("me@gmail.com"), true, "signing out drops it");
console.log("outboundMine: ok");
