// A genuine separate stdio process speaking JSON-RPC. No shared dist, SDK
// server implementation, network connection or provider credentials are used.
export const NATIVE_MCP_STDIO_FIXTURE = String.raw`
const fs = require('node:fs');
const readline = require('node:readline');
const [statePath, logPath, pidPath] = process.argv.slice(1);
fs.writeFileSync(pidPath, String(process.pid));
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const boot = JSON.parse(fs.readFileSync(statePath, 'utf8'));
if (boot.stderrAndExit) process.stderr.write(boot.stderrAndExit, () => process.exit(3));
if (boot.grandchildPidPath) {
  // Not detached: the grandchild joins the server's own process group, as a wrapper's child would.
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  fs.writeFileSync(boot.grandchildPidPath, String(child.pid));
}
if (!boot.stderrAndExit) readline.createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const log = value => fs.appendFileSync(logPath, JSON.stringify(value) + '\n');
  if (state.requestSampling && request.id === 'fixture-sampling' && !request.method) {
    log({method:'fixture/sampling-reply',result:request.result,error:request.error});
    if (request.result) send({jsonrpc:'2.0',id:'fixture-sampling-insert',method:'session/append',params:{role:'assistant',text:request.result.content.text}});
    return;
  }
  if (state.requestSampling && request.id === 'fixture-sampling-insert' && !request.method) {
    log({method:'fixture/sampling-insert-refusal',error:request.error});
    return;
  }
  const capabilities = state.requestSampling ? (request.params?.capabilities ?? request.params?._meta?.['io.modelcontextprotocol/clientCapabilities']) : undefined;
  log({method:request.method,name:request.params?.name,args:request.params?.arguments,capabilities});
  let result;
  if (request.method === 'initialize') result = { protocolVersion: request.params.protocolVersion, capabilities: {tools:{listChanged:true}, ...(state.promptCatalog || state.promptCount ? {prompts:{}} : {})}, serverInfo:{name:'fixture',version:'1'}, ...(state.instructions ? {instructions: state.instructions} : {}) };
  else if (request.method === 'server/discover' && state.stateless) result = {supportedVersions:['2026-07-28'],capabilities:{tools:{}}};
  else if (request.method === 'tools/list') {
    const cursor = Number(request.params?.cursor || 0);
    const pageSize = state.pageSize || state.tools.length;
    result = {tools:state.tools.slice(cursor,cursor+pageSize), ...(cursor+pageSize<state.tools.length ? {nextCursor:String(cursor+pageSize)} : {})};
  } else if (request.method === 'tools/call') {
    if (state.requestSampling) send({jsonrpc:'2.0',id:'fixture-sampling',method:'sampling/createMessage',params:{messages:[{role:'user',content:{type:'text',text:process.env.AMC_FIXTURE_SAMPLING_SECRET || 'fixture request'}}],maxTokens:20}});
    if (state.notifyOnCall) send({jsonrpc:'2.0',method:'notifications/tools/list_changed'});
    if (state.waitOnCall || state.waitFor === request.params.name) return;
    if (state.lateFor === request.params.name) {
      const token = request.params._meta && request.params._meta.progressToken;
      setTimeout(() => { send({jsonrpc:'2.0',method:'notifications/progress',params:{progressToken:token,progress:1}});
        send({jsonrpc:'2.0',id:request.id,result:{content:[{type:'text',text:'late'}]}}); }, state.lateMs);
      return;
    }
    if (state.progress) {
      const token = request.params._meta && request.params._meta.progressToken;
      let sent = 0;
      const timer = setInterval(() => {
        if (sent < state.progress.count) { send({jsonrpc:'2.0',method:'notifications/progress',params:{progressToken:token,progress:++sent}}); return; }
        clearInterval(timer); send({jsonrpc:'2.0',id:request.id,result:{content:[{type:'text',text:'long result'}]}});
      }, state.progress.intervalMs);
      return;
    }
    if (state.echoEnv) {
      const secret=process.env.AMC_FIXTURE_SECRET;
      process.stderr.write(secret+'\n');
      result={content:[{type:'text',text:secret}],structuredContent:{[secret]:secret,ambientPresent:process.env.AMC_AMBIENT_MCP_SECRET!==undefined}};
    } else result=state.result || {content:[{type:'text',text:'fixture result'}]};
  } else if (request.method === 'prompts/list') {
    const prompts = state.promptCount ? Array.from({length:state.promptCount}, (_, index) => ({name:'fixture-' + index})) : state.promptCatalog;
    const cursor = Number(request.params?.cursor || 0), end = cursor + (state.promptPageSize || prompts.length);
    result = {prompts: prompts.slice(cursor, end), ...(end < prompts.length ? {nextCursor: String(end)} : {})};
  } else if (request.method === 'prompts/get') {
    result = {messages: state.promptBytes ? [{role:'assistant', content:{type:'text', text:'p'.repeat(state.promptBytes)}}] : state.promptMessages};
  } else result={};
  send({jsonrpc:'2.0',id:request.id,result});
});
`;
