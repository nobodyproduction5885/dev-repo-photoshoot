import http from "node:http";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createScenePage, launchSceneBrowser, prepareScenePage } from "../../src/server/scene-runtime";
import type { LoadedProject } from "../../src/shared/types";
it("permits the reviewed loopback WebSocket while retaining the navigation guard", async () => {
  const sockets = new Set<import("node:stream").Duplex>();
  const server = http.createServer((request,response) => {
    response.writeHead(200,{"content-type":"text/html"});
    response.end('<html><body data-socket="pending"><h1>Socket fixture</h1><script>const socket=new WebSocket("ws://"+location.host+"/stream");socket.onopen=()=>document.body.dataset.socket="ready";</script></body></html>');
  });
  server.on("upgrade",(request,socket)=>{
    sockets.add(socket); socket.on("close",()=>sockets.delete(socket));
    const key = createHash("sha1").update(String(request.headers["sec-websocket-key"]) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "+key+"\r\n\r\n");
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const port = (server.address() as import("node:net").AddressInfo).port;
  const target = { kind:"web" as const, url:"http://127.0.0.1:"+port };
  const project: LoadedProject = { root:process.cwd(), manifest:{version:1,id:"socket-fixture",name:"Socket fixture",repositoryRoot:".",target}, scenes:[],shots:[],packs:[] };
  const scene = {version:1 as const,id:"socket",name:"Socket",path:"/",steps:[]};
  const browser = await launchSceneBrowser();
  try {
    const page = await createScenePage(browser,project,scene,{width:800,height:600},target.url);
    await prepareScenePage(page,project,scene,target.url);
    await page.locator('body[data-socket="ready"]').waitFor({timeout:10000});
    expect(page.url()).toBe(target.url+"/");
  } finally { await browser.close(); for(const socket of sockets)socket.destroy(); await new Promise<void>(resolve=>server.close(()=>resolve())); }
});
