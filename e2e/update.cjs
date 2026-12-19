const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {startMock,connect,projectFor,launchBrowser}=require("./stage0-local.cjs");
async function run(){
 const core=await startMock();let client,browser;
 try{
 client=await connect(core);
 const project=await projectFor(client,"제품 소개");
 browser=await launchBrowser();
 const test=await browser.newPage();
 const video=await test.evaluate(async()=>{
 const c=document.createElement('canvas');c.width=270;c.height=480;
 const g=c.getContext("2d"),s=c.captureStream(10),m=new MediaRecorder(s,{mimeType:'video/webm'}),data=[];
 m.ondataavailable=e=>data.push(e.data);
 const finish=new Promise(resolve=>m.onstop=async()=>resolve(btoa(String.fromCharCode(...new Uint8Array(await new Blob(data).arrayBuffer())))));
 m.start();for(let i=0;i<12;i++){g.fillStyle="#0b2a6b";g.fillRect(0,0,270,480);g.fillStyle="#f26b1d";g.fillRect(32,110,20+i*6,7);g.fillStyle="white";g.font="bold 30px sans-serif";g.fillText("Youhaness",32,170);g.font="18px sans-serif";g.fillText("1.4.0",32,206);await new Promise(r=>setTimeout(r,100))}
 m.stop();return finish});
 await test.close();
 client.send({type:"send",threadId:project.coordinatorThreadId,text:"/say 영상과 원고를 확인해 주세요.",uploads:[{name:"intro.webm",mime:"video/webm",data:video},{name:"notes.txt",mime:"text/plain",data:"YWJj"}]});
 await client.wait("files",es=>es.some(e=>e.message?.attachments?.length===2));
 const jobs=[{title:"영상 자막 편집",task:'/tool update_checklist '+JSON.stringify({text:"영상 편집\n✓ 원고 확인\n✱ 자막 위치 조정\n○ 내보내기"})+'\n/say 마지막 장면을 편집하고 있습니다.\n/hold'},{title:"원고 수정",task:"/cmd echo review"},{title:"표지 시안 검토",task:"/say 시안을 준비했습니다."}];
 client.send({type:"send",threadId:project.coordinatorThreadId,text:jobs.map(j=>"/tool spawn_thread "+JSON.stringify(j)).join("\n")});
 const worker=await client.wait("cover",es=>es.find(e=>e.thread?.title===jobs[2].title)?.thread);
 await client.wait("cover reply",es=>es.some(e=>e.message?.threadId===worker.id&&e.message.author==="agent"&&!e.message.partial));
 await client.wait("idle",es=>es.findLast(e=>e.thread?.id===worker.id)?.thread.state==="idle");
 client.send({type:"setThreadState",threadId:worker.id,state:"done"});
 const folder=process.env.YOUHANESS_E2E_SHOTS;
 for(const [width,height] of [[390,844],[1366,680],[360,800],[1640,880]])for(const colorScheme of ["light","dark"]){
 const mobile=width<500,page=await browser.newPage({viewport:{width,height},locale:"ko-KR",isMobile:mobile,hasTouch:mobile,colorScheme});
 const errs=[];page.on("pageerror",e=>errs.push(e.message));page.setDefaultTimeout(5500);
 const shot=async name=>{await page.waitForTimeout(260);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));if(folder){fs.mkdirSync(folder,{recursive:true});await page.screenshot({path:path.join(folder,width+"-"+colorScheme+"-"+name+".png"),animations:"disabled"})}};
 await core.open(page);
 await page.locator("main.center .composer textarea").waitFor();
 if(mobile)await page.locator("main.center header button").first().click();
 await page.locator(".completion-open").click();
 await page.locator(".completion-row").waitFor();await shot("results");
 await page.locator(".completion-all").click();await page.locator(".undo-bar button").click();await page.locator(".completion-row").waitFor();
 await page.keyboard.press("Escape");
 if(mobile)await page.locator(".project-btn").first().click();
 await page.locator("main.center").getByText("intro.webm",{exact:true}).last().click();
 await page.locator(".vp-bar").waitFor();await shot("video");
 await page.locator(".pick-toggle").click();assert.equal(await page.locator(".pick-row").count(),2);await page.locator(".pick-toggle").click();
 await page.keyboard.press("Escape");
 if(mobile)await page.locator("main.center header button").last().click();
 await page.locator(".list-thread").first().waitFor();await shot("list");
 await page.locator(".list-thread").filter({hasText:jobs[1].title}).click();await page.locator(".thread-pane .approval").first().waitFor();await shot("approval");
 await page.locator(mobile?".thread-pane .pane-head>.link-btn":".thread-pane .pane-head>.icon-btn").last().click();
 await page.locator(".list-thread").filter({hasText:jobs[0].title}).click();
 await page.locator(".thread-pane .activity-line").waitFor();await shot("active");
 if(mobile)assert(await page.locator(".thread-pane .messages").evaluate(el=>el.getBoundingClientRect().top<=144));
 console.log(width,colorScheme,await page.locator(".thread-pane .messages").evaluate(e=>e.getBoundingClientRect().top));assert.deepEqual(errs,[]);await page.close()
 }
 }finally{await browser?.close();client?.socket.close();await core.stop()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
