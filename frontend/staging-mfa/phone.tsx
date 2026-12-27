import React,{useEffect,useState} from "react";
import {createRoot} from "react-dom/client";
import {BrowserRouter} from "react-router-dom";
import {AuthProvider,useAuthContext} from "../src/auth/AuthContext";
import {HomeI18nProvider} from "../src/contexts/HomeI18nContext";
import {useUiLabels} from "../src/hooks/useUiLabels";
import LoginPage, {LoginLanguage} from "../src/pages/LoginPage";
import {authFetch} from "../src/services/authService";
import {stagingMfa as labels} from "../src/i18n/uiLabels.fr";
import "../src/index.css";

function Mobile(){
 const {t}=useUiLabels();
 useEffect(()=>{document.title=t(labels.mobileTitle)},[t]);
 const {user,isAuthenticated,logout}=useAuthContext();
 const [confirmed,setConfirmed]=useState<boolean|null>(null);
 useEffect(()=>{
  if(!isAuthenticated){setConfirmed(null);return}
  let active=true;
  authFetch("/api/auth/session").then(async r=>{
    const ok=r.ok && (await r.json()).data.user.role==="SUPERADMIN";
    if(active)setConfirmed(ok);
  }).catch(()=>{if(active)setConfirmed(false)});
  return ()=>{active=false};
 },[isAuthenticated]);
 return <main style={{margin:"1rem auto",width:"94%",maxWidth:460,background:"white",borderRadius:18,overflow:"hidden",color:"#15353b"}}>
  <header style={{background:"#102c36",color:"white",fontWeight:700,padding:20}}>{t(labels.mobileTitle)} · {t(labels.testEnv)}</header>
  {isAuthenticated && user ? <section style={{padding:24}}>
    <LoginLanguage/><h1 style={{fontSize:23,fontWeight:700}}>{confirmed===null?t(labels.hold):confirmed?t(labels.sessionReady):t(labels.mobileFailure)}</h1>
    {confirmed && <p style={{marginBlock:16}}>{t(labels.mobileHelp)}</p>}
    <button style={{background:"#006f64",color:"white",width:"100%",padding:14,borderRadius:10}} onClick={async()=>{await logout();window.location.replace("/login")}}>{t(labels.leave)}</button>
  </section>:<LoginPage loginTest/>}
 </main>
}
createRoot(document.getElementById("root")!).render(<BrowserRouter><HomeI18nProvider><AuthProvider><Mobile/></AuthProvider></HomeI18nProvider></BrowserRouter>);
