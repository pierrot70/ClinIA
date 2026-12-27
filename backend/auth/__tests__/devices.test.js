import {it, expect, vi} from "vitest";
import {createHash} from "node:crypto";
import mongoose from "mongoose";

it("keeps recognition browser-specific, expiring, revocable and bound to credentials",async()=>{
    const user={_id:"sample",role:"SUPERADMIN",email:"user@example.test",isActive:true,passwordHash:"test"};
    const cfg={id:user._id,email:createHash("sha256").update(user.email).digest("hex"),phoneHash:"test"};
    const rows=new Map();
    const collection=vi.spyOn(mongoose.connection,"collection").mockReturnValue({
        createIndex:async()=>{},
        insertOne:async row=>rows.set(row._id,row),
        findOne:async q=>{
            const row=rows.get(q._id);
            return row && row.binding===q.binding && row.expires>q.expires.$gt?row:null;
        },
        deleteOne:async q=>rows.delete(q._id)
    });
    vi.stubEnv("NODE_ENV","development");
    vi.doMock("node:fs",async(importOriginal)=>({...await importOriginal(),existsSync:()=>true,readFileSync:()=>JSON.stringify(cfg)}));
    vi.useFakeTimers();
    try{
        const stage=await import("../loginStage.js");
        const req={headers:{origin:"http://localhost:5174"}};
        const res={cookie:vi.fn(),clearCookie:vi.fn(),sendStatus:vi.fn()};
        const enroll=async()=>{
            await stage.remember(user,req,res);
            const [key,value,opts]=res.cookie.mock.calls.at(-1);
            expect(opts).toMatchObject({maxAge:2592000000,httpOnly:true,secure:true,sameSite:"strict"});
            expect(rows.has(value)).toBe(false);
            return {headers:{...req.headers,cookie:key+"="+value}};
        };
        const a=await enroll(),b=await enroll();
        expect(await stage.recognized(user,a)).toBe(true);
        expect(await stage.recognized({...user,authVersion:1},a)).toBe(false);
        expect(await stage.recognized({...user,passwordHash:"changed"},a)).toBe(false);
        expect(await stage.recognized({...user,_id:"other"},a)).toBe(false);
        await stage.forget(a,res);
        expect(await stage.recognized(user,a)).toBe(false);
        expect(await stage.recognized(user,b)).toBe(true);
        vi.advanceTimersByTime(2592000000);
        expect(await stage.recognized(user,b)).toBe(false);
    }finally{
        collection.mockRestore();vi.useRealTimers();vi.unstubAllEnvs();vi.doUnmock("node:fs");
    }
});

it("ignores even a present local SMS configuration in production", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    const read = vi.fn(() => "{}");
    vi.doMock("node:fs", async (original) => ({
        ...await original(), existsSync: () => true, readFileSync: read
    }));
    try {
        const stage = await import("../loginStage.js");
        expect(stage.enabled()).toBe(false);
        expect(read).not.toHaveBeenCalled();
        await expect(stage.sms("send")).rejects.toThrow("disabled");
    } finally {
        vi.doUnmock("node:fs");
        vi.unstubAllEnvs();
        vi.resetModules();
    }
});
