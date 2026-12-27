import {build} from "vite";
import react from "@vitejs/plugin-react";
await build({configFile:false,plugins:[react()],publicDir:false,envFile:false,define:{"import.meta.env.VITE_API_URL":'""'},build:{outDir:"staging-mfa/mobile-dist",sourcemap:false,rollupOptions:{input:"staging-mfa/phone.html"}}});
