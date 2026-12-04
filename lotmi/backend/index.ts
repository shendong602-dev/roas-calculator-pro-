import { calculatorGzip } from "./calculator.ts";

const publicOrigin = "https://shendong602-dev.github.io";
const cors = {
  "Access-Control-Allow-Origin": publicOrigin,
  "Access-Control-Allow-Headers": "content-type, authorization",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Vary": "Origin",
};
const reply = (body: object, status = 200) => Response.json(body, {status, headers:cors});
const hex = (bytes: Uint8Array) => [...bytes].map(value=>value.toString(16).padStart(2,"0")).join("");
const hash = async (value: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value))));

async function rpc(name: string, args: object) {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const url = Deno.env.get("SUPABASE_URL");
  if (!key || !url) throw new Error("Backend configuration is unavailable");
  const response = await fetch(url+"/rest/v1/rpc/"+name,{
    method:"POST",headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json"},
    body:JSON.stringify(args),
  });
  if (!response.ok) throw new Error("Database unavailable");
  return response.json();
}

let cachedCalculator: Promise<string> | undefined;
function calculator() {
  cachedCalculator ??= new Response(
    new Blob([Uint8Array.from(atob(calculatorGzip),c=>c.charCodeAt(0))]).stream()
      .pipeThrough(new DecompressionStream("gzip")),
  ).text();
  return cachedCalculator;
}

Deno.serve(async request=>{
  if (request.headers.get("Origin")!==publicOrigin) return new Response(null,{status:403});
  if (request.method==="OPTIONS") return new Response(null,{status:204,headers:cors});
  if (request.method!=="POST") return reply({error:"请从计算器页面操作。"},405);

  try {
    const raw=await request.text();
    if (raw.length>1024) return reply({error:"请求内容过长。"},400);
    const data=JSON.parse(raw);
    if (data?.action==="issue") {
      const bearer=request.headers.get("Authorization") || "";
      if (!/^Bearer [A-Za-z0-9_-]{24,96}$/.test(bearer)) return reply({error:"管理员密钥有误。"},401);
      if (!Number.isInteger(data.count) || data.count<0 || data.count>100) {
        return reply({error:"一次可生成 1–100 个激活码。"},400);
      }
      const codes=Array.from({length:data.count},()=>{
        const value=hex(crypto.getRandomValues(new Uint8Array(16))).toUpperCase();
        return "LM-"+value.match(/.{8}/g)!.join("-");
      });
      const result=await rpc("lotmi_issue_v1",{
        p_admin:await hash(bearer.slice(7)),
        p_codes:await Promise.all(codes.map(code=>hash(code.replaceAll("-","")))),
      });
      return result.ok ? reply({...result,codes}) : reply({error:result.error},401);
    }

    if (!["status","trial","redeem"].includes(data?.action) || !/^[0-9a-f]{64}$/.test(data.browser || "")) {
      return reply({error:"请求格式无效。"},400);
    }
    const code=typeof data.code==="string" ? data.code.toUpperCase().replace(/[-\s]/g,"") : "";
    if (data.action==="redeem" && !/^LM[0-9A-F]{32}$/.test(code)) return reply({error:"请输入完整的激活码。"},400);
    const result=await rpc("lotmi_access_v1",{
      p_action:data.action,p_browser:await hash(data.browser),p_code:code?await hash(code):null,
    });
    if (!result.ok) return reply({error:result.error},data.action==="trial"?403:409);
    if (result.activated || data.action==="trial") {
      const badge=result.activated?"已激活":("免费试用 "+(3-result.remaining)+"/3");
      return reply({...result,html:(await calculator()).replace("<!--ACCESS_BADGE-->",'<span class="pill">'+badge+'</span>')});
    }
    return reply(result);
  } catch {
    return reply({error:"暂时无法连接发码服务，请重试。"},503);
  }
});
