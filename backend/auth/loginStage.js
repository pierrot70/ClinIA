import { readFileSync, existsSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { parseCookies } from "./sessionCookies.js";

const file = new URL("../.env.sms.local", import.meta.url);
const config = process.env.NODE_ENV === "development" && existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8")) : null;
const name = "__Host-ClinIAStageLogin";
const options = { secure: true, httpOnly: true, sameSite: "strict", path: "/" };
const lifetime = 30 * 86400000;
const hash = text => createHash("sha256").update(text).digest("hex");
const devices = () => mongoose.connection.collection("stagingLoginDevices");
const current = req => hash(parseCookies(req.headers?.cookie)[name] || "");
export const enabled = () => Boolean(config);
export const eligible = user => Boolean(config && String(user._id) === config.id &&
    user.role === "SUPERADMIN" && user.isActive && hash(user.email || "") === config.email);
export const mobile = () => config?.mobile;
export const local = req => req.headers?.origin === "http://localhost:5174" ||
    Boolean(mobile() && req.headers?.origin === mobile());
export const destination = () => config.mask;
export function binding(user) {
    return hash(JSON.stringify([String(user._id), user.authVersion ?? 0, user.passwordHash,
        user.mfaEnabled,user.mfaRequired,user.role,config.phoneHash]));
}
export async function recognized(user, req) {
    if (!local(req) || !eligible(user) || !req.headers.cookie || user.mustChangePasswordOnNextLogin || user.passwordResetRequired) return false;
    return Boolean(await devices().findOne({ _id: current(req), binding: binding(user), expires: { $gt: new Date() } }));
}
export async function remember(user, req, res) {
    if (!local(req) || !eligible(user) || user.mustChangePasswordOnNextLogin || user.passwordResetRequired) return;
    const key = randomBytes(32).toString("hex");
    await devices().createIndex({expires:1},{expireAfterSeconds:0});
    await devices().insertOne({ _id: hash(key), binding: binding(user), expires: new Date(Date.now()+lifetime) });
    res.cookie(name,key,{...options,maxAge:lifetime});
}
export async function forget(req,res) {
    if(!enabled() || !local(req)) return res.sendStatus(403);
    await devices().deleteOne({_id:current(req)});
    res.clearCookie(name,options);
    return res.sendStatus(204);
}
export async function sms(action, challenge, code, locale) {
    if(!enabled()) throw Error("disabled");
    const response = await fetch("http://clinia-mfa-staging:5188/"+action,{
        method:"POST",redirect:"error",signal:AbortSignal.timeout(12500),
        headers:{"Content-Type":"application/json",Authorization:"Bearer "+config.key},
        body:JSON.stringify({challenge,code,locale})
    });
    if(!response.ok) throw Error("unavailable");
    return response.json();
}
