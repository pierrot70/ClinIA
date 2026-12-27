import assert from "node:assert/strict";
import express from 'express';
import mongoose from 'mongoose';
import router from '../routes/consultations.js';
import {loi25DataLeakGuard} from '../middleware/loi25DataLeakGuard.js';
import {randomUUID} from "node:crypto";
const uri="mongodb://127.0.0.1:27183/?directConnection=true&replicaSet=clinia_symptom_fixture";
assert.ok(["development", "production"].includes(process.env.NODE_ENV));
const dev = process.env.NODE_ENV === "development";
const collection = suffix => db.collection((dev ? "stagingNote" : "consultationNote") + suffix);

const dbName="clinia_synthetic_review_"+randomUUID().replaceAll("-","");
await mongoose.connect(uri,{dbName,autoCreate:false,autoIndex:false});
const db=mongoose.connection;
assert.equal(db.host,"127.0.0.1");assert.equal(db.name,dbName);
assert.equal((await db.db.listCollections().toArray()).length,0);
let server;
try {
 const id=()=>new mongoose.Types.ObjectId();
 const who=id(),spec=id(),patient=id(),apt=id();
 const insert=(coll,data)=>db.collection(coll).insertOne(data);
 await insert("adminusers",{_id:who,username:"testdoctor",role:"MEDECIN",isActive:true});
 await insert("specialists",{_id:spec,accountUserId:who});
 await insert("patients",{_id:patient,nom:"Skydive",prenom:"Clara",ownerUserId:who});
 await insert("appointments",{_id:apt,specialist:spec,patient,status:"scheduled"});
 const source={_id:apt,patientId:patient,physicianId:who,scenario:"symptom-02-v1",symptom:"nausea",statement:"Mal de tete et envie de vomir."};
 await insert("stagingPatientStatements",source);
 await db.createCollection("stagingSymptomDecisions");await db.createCollection("patientauditlogs");
 const app=express();app.use(express.json());
 let actor={role:"MEDECIN",userId:String(who),username:"testdoctor"};
 app.use("/api/consultations",(req,res,next)=>{req.auth=actor;next()},loi25DataLeakGuard,router);
 server=app.listen(0,"127.0.0.1");await new Promise(r=>server.once('listening',r));
 const url='http://127.0.0.1:'+server.address().port+'/api/consultations/'+apt;
 const post=async b=>(await fetch(url+"/symptom-decisions",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)})).status;
 const read=async()=>{const r=await fetch(url);assert.equal(r.status,200);return (await r.json()).data.symptomReview};
 if (!dev) {
   assert.equal(await read(), undefined);
   assert.equal(await post({}), 404);
   assert.equal((await fetch(url+"/patient-correction",{method:"POST"})).status,404);
 } else {
 assert.equal((await read()).history.length,0);
 const data={choice:"not_relevant",reason:"Motif fictif",version:0,confirmed:true};
 for(const invalid of [{reason:"  "},{choice:"fake"},{author:"fake"},{statement:"fake"},{confirmed:false}])assert.equal(await post({...data,...invalid}),400);
 actor.role="IPS";assert.equal(await post(data),403);actor.role="MEDECIN";
 actor.userId=String(id());assert.equal(await post(data),403);actor.userId=String(who);
 assert.equal(await post(data),201);
 const first=await read();assert.equal(first.history[0].author,"testdoctor");assert.equal(first.history[0].reason,data.reason);
 assert.equal(await post(data),409);
 const statuses=await Promise.all(["clarify","keep"].map(choice=>post({...data,choice,version:1})));
 assert.deepEqual(statuses.sort(),[201,409]);
 const second=await read();assert.equal(second.history.length,2);
 assert.deepEqual(second.history[1],first.history[0]);assert.equal(second.statement,source.statement);
 assert.deepEqual(await db.collection("stagingPatientStatements").findOne({_id:apt}),source);
 assert.equal(await db.collection("patientauditlogs").countDocuments({changedFields:"symptomDecision"}),2);
 assert.equal(await post({...data,choice:"clarify",version:2}),201);
 const before=await read();
 const payload={correction:before.proposedCorrection,version:3,confirmed:true};
 const rectify=async (extra={})=>(await fetch(url+"/patient-correction",{method:"POST",
     headers:{"Content-Type":"application/json"},body:JSON.stringify({...payload,...extra})})).status;
 for(const invalid of [{confirmed:false},{correction:"fake"},{author:"fake"},{choice:"keep"}])
     assert.equal(await rectify(invalid),400);
 actor.role="IPS";assert.equal(await rectify(),403);actor.role="MEDECIN";
 actor.userId=String(id());assert.equal(await rectify(),403);actor.userId=String(who);
 assert.equal(await rectify({version:2}),409);
 assert.deepEqual((await Promise.all([rectify(),rectify()])).sort(),[201,409]);
 assert.equal(await post({...data,version:3}),409);
 const after=await read();
 assert.deepEqual(after.history,before.history);
 assert.equal(after.history.length,3);
 assert.equal(after.correction.author,"testdoctor");
 assert.equal(after.correction.correction,payload.correction);
 assert.equal(after.proposedCorrection,undefined);
 assert.equal(after.statement,source.statement);
 assert.deepEqual(await db.collection("stagingPatientStatements").findOne({_id:apt}),source);
 assert.equal(await db.collection("patientauditlogs").countDocuments({changedFields:"patientCorrection"}),1);
 }
 const records=mongoose.models.PatientConsultationNote.collection;

 const old={_id:id(),patientId:patient,appointmentId:apt,authorUserId:who,note:"Synthetic original",createdAt:new Date(0)};
 await records.insertOne(old);
 const send=async (path,body)=>(await fetch(url+"/notes"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)})).status;
 const ai={tool:"ChatGPT Skydive",modelVersion:null};
 const review={method:"assisted",confirmed:true,ai};
 const path="/"+old._id+"/validation";
 const detail=async()=> (await (await fetch(url)).json()).data;
 assert.equal((await detail()).notes[0].canValidate,true);
 actor.role="IPS";assert.equal(await send(path,review),403);actor.role="MEDECIN";
 const other={...old,_id:id(),authorUserId:id()};
 await records.insertOne(other);
 assert.equal(await send("/"+other._id+"/validation",review),403);
 for(const bad of [undefined,{...review,ai:undefined},{...review,ai:{tool:"Test"}},
     {...review,ai:{...ai,tool:" "}}, {...review,ai:{...ai,modelVersion:{"x":1}}},
     {...review,ai:{...ai,declaredBy:"fake"}},{...review,method:"manual"},{...review,confirmed:false},{...review,method:"fake"},{...review,validator:"fake"}]){
     assert.equal(await send("",{note:"Synthetic test",review:bad}),400);
 }
 assert.equal(await records.countDocuments({}),2);
 assert.equal(await send(path,review),201);
 assert.equal(await send(path,review),409);
 assert.deepEqual(await records.findOne({_id:old._id}),old);
 for(const method of ["manual","assisted"])assert.equal(await send("",{note:"Synthetic "+method,review:method==="manual"?{method,confirmed:true}:review}),201);
 const saved=await detail();
 assert.equal(saved.reviewRequired,true);
 assert.ok(saved.aiTools.includes("ChatGPT Skydive"));
 assert.equal(new Set(saved.aiTools).size,saved.aiTools.length);
 const original=saved.notes.find(n=>n._id===String(old._id));
 assert.equal(original.review.method,"assisted");
 assert.equal(original.review.validator,"testdoctor");
 assert.ok(Date.parse(original.review.validatedAt)>Date.parse(original.createdAt));
 assert.equal(saved.notes.find(n=>n.note==="Synthetic manual").review.method,"manual");
 assert.equal(await db.collection("patientauditlogs").countDocuments({action:"CONSULTATION_NOTE_VALIDATE"}),3);
 const suffix="/"+old._id+"/addenda";
 assert.equal(original.review.ai.tool,ai.tool);
 assert.equal(original.review.ai.modelVersion,null);
 assert.equal(original.review.ai.declaredBy,"testdoctor");
 const addition={text:"Synthetic clarification",reason:"Synthetic reason",previous:0,
     review:{...review,ai:{tool:"Synthetic Assistant",modelVersion:"Test-2.1"}}};
 const newNote={...old,_id:id()};
 await records.insertOne(newNote);
 for(const bad of [{text:" "},{reason:" "},{previous:-1},{validator:"fake"},{review:{...review,confirmed:false}}])
     assert.equal(await send(suffix,{...addition,...bad}),400);
 actor.role="IPS";assert.equal(await send(suffix,addition),403);actor.role="MEDECIN";
 for (const target of [newNote,other]) assert.equal(await send("/"+target._id+"/addenda",addition),403);
 assert.deepEqual((await Promise.all([send(suffix,addition),send(suffix,addition)])).sort(),[201,409]);
 assert.equal(await send(suffix,{...addition,previous:1,text:"Second",review:{confirmed:true,method:"manual"}}),201);
 const updated=(await detail()).notes.find(n=>n._id===String(old._id));
 assert.deepEqual(updated.review,original.review);
 assert.deepEqual(await records.findOne({_id:old._id}),old);
 assert.equal(updated.canAppend,true);
 assert.deepEqual(updated.addenda.map(a=>a.method),["assisted","manual"]);
 assert.equal(updated.addenda[0].text,addition.text);
 assert.equal(updated.addenda[0].reason,addition.reason);
 assert.equal(updated.addenda[0].validator,"testdoctor");
 const events=await db.collection("patientauditlogs").find({action:"CONSULTATION_ADDENDUM_CREATE"}).toArray();
 assert.equal(events.length,2);
 assert.ok(!JSON.stringify(events).includes("Synthetic"));
 assert.equal(updated.addenda[0].ai.modelVersion,"Test-2.1");
 assert.equal(updated.addenda[0].ai.tool,"Synthetic Assistant");
 assert.equal(updated.addenda[1].ai,undefined);
 const legacy={...old,_id:id()};
 await records.insertOne(legacy);
 const prior={_id:legacy._id,appointmentId:apt,patientId:patient,validatorId:who,validator:"testdoctor",
     validatedAt:new Date(1),method:"assisted",confirmed:true,role:"MEDECIN"};
 const priorAdd={...prior,_id:String(legacy._id)+"/1",noteId:legacy._id,number:1,text:"Earlier addition"};
 await collection("Validations").insertOne(prior);
 await collection("Addenda").insertOne(priorAdd);
 const declare=(number,fields={},target=legacy._id)=>send("/"+target+"/ai-declaration",
     {number,confirmed:true,ai:{...ai,tool:"Chat GPT  SkyDive"},...fields});
 assert.equal(await declare(0),400);
 assert.equal(await declare(null,{confirmed:false}),400);
 assert.equal(await declare(2),403);
 assert.equal(await declare(null,{},other._id),403);
 assert.equal(await declare(2,{},old._id),403);
 actor.role="IPS";assert.equal(await declare(null),403);actor.role="MEDECIN";
 assert.deepEqual((await Promise.all([declare(null),declare(null)])).sort(),[201,409]);
 assert.equal(await declare(1,{ai:addition.review.ai}),201);
 assert.equal(await declare(1),409);
 const enriched=(await detail()).notes.find(n=>n._id===String(legacy._id));
 assert.equal(enriched.review.ai.tool,ai.tool);
 const registry=collection("AiDeclarations");
 assert.equal((await registry.findOne({noteId:legacy._id,number:null})).tool,"ChatGPT Skydive");
 const previous={...legacy,_id:id()};
 await records.insertOne(previous);
 await collection("Validations").insertOne({...prior,_id:previous._id});
 const raw={_id:String(previous._id)+"/note",noteId:previous._id,patientId:patient,number:null,
     tool:"ChatGPT SkyDive",modelVersion:null,declaredAt:new Date(2),declaredBy:"testdoctor"};
 await registry.insertOne(raw);
 assert.equal((await detail()).notes.find(n=>n._id===String(previous._id)).review.ai.tool,"ChatGPT Skydive");
 assert.deepEqual(await registry.findOne({_id:raw._id}),raw);
 console.log("PASS catalog, normalized write, legacy read without mutation, custom tool");
 assert.equal(enriched.addenda[0].ai.modelVersion,"Test-2.1");
 assert.deepEqual(await collection("Validations").findOne({_id:legacy._id}),prior);
 assert.deepEqual(await collection("Addenda").findOne({_id:priorAdd._id}),priorAdd);
 const declarations=await db.collection("patientauditlogs").find({action:"CONSULTATION_AI_DECLARE"}).toArray();
 assert.equal(declarations.length,5);
 assert.ok(!JSON.stringify(declarations).includes(ai.tool));
 console.log("PASS AI attribution, legacy records, unknown model, access, audit, duplicates");
 console.log("PASS addenda, immutable note and validation, concurrent retry, audit");
 console.log("PASS standalone validation, note creation, permissions, rollback, attribution");
 if (!dev) assert.equal((await db.db.listCollections().toArray()).some(c=>c.name.startsWith("stagingNote")),false);
 console.log("PASS isolated HTTP, audit, access, concurrency",process.env.NODE_ENV);
}finally{
 server?.close();

 await mongoose.disconnect();
}
