'use strict';
// GitHub Releases 在线更新：检查版本、下载更新包、落地待安装文件、下次启动覆盖生效。
const fs=require('node:fs'),path=require('node:path'),https=require('node:https'),crypto=require('node:crypto');
const {execFile}=require('node:child_process');

const OWNER='iamlivehaha',REPO='DesktopPet_XenoBlade2';
const LATEST_API=`https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`;
const UA='MythraDesktopPet-Updater/1.0';
const BINARY_FILE=/\.(exe|dll)$/i;
// 热更只携带明确列出的美术目录，避免把整个 264M assets 目录塞进增量包。
const HOT_UPDATE_ASSET_PATHS=['assets/monster-attacks','assets/monster-icons'];
function normalizedAssetPaths(){
  return HOT_UPDATE_ASSET_PATHS.map(p=>String(p).replace(/\\/g,'/').replace(/^\/+|\/+$/g,''))
    .filter(p=>p.startsWith('assets/')&&!p.split('/').includes('..'));
}

function normalizeVersion(v){return String(v||'').trim().replace(/^v/i,'').split('-')[0];}
function versionParts(v){return normalizeVersion(v).split('.').map(n=>Number.parseInt(n,10)||0);}
function compareVersions(a,b){
  const A=versionParts(a),B=versionParts(b),n=Math.max(A.length,B.length);
  for(let i=0;i<n;i++){const x=A[i]||0,y=B[i]||0;if(x!==y)return x>y?1:-1;}
  return 0;
}
function currentVersion(){
  try{return JSON.parse(fs.readFileSync(path.join(__dirname,'version.json'),'utf8')).version;}
  catch{return '0.0.0';}
}
function request(url,redirects=5){
  return new Promise((resolve,reject)=>{
    https.get(url,{headers:{'User-Agent':UA,'Accept':'application/vnd.github+json'}},res=>{
      if(res.statusCode>=300&&res.statusCode<400&&res.headers.location&&redirects>0){
        res.resume();request(res.headers.location,redirects-1).then(resolve,reject);return;
      }
      if(res.statusCode!==200){res.resume();reject(new Error('HTTP '+res.statusCode));return;}
      const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve(Buffer.concat(chunks)));
    }).on('error',reject);
  });
}
function download(url,dest,redirects=5){
  return new Promise((resolve,reject)=>{
    https.get(url,{headers:{'User-Agent':UA}},res=>{
      if(res.statusCode>=300&&res.statusCode<400&&res.headers.location&&redirects>0){
        res.resume();download(res.headers.location,dest,redirects-1).then(resolve,reject);return;
      }
      if(res.statusCode!==200){res.resume();reject(new Error('HTTP '+res.statusCode));return;}
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      const tmp=dest+'.part',ws=fs.createWriteStream(tmp);
      ws.on('error',reject);
      res.on('error',reject);
      res.pipe(ws);ws.on('finish',()=>ws.close(()=>{fs.renameSync(tmp,dest);resolve(dest);}));
    }).on('error',reject);
  });
}
async function check(){
  const rel=JSON.parse((await request(LATEST_API)).toString('utf8'));
  const version=normalizeVersion(rel.tag_name);
  const assets=rel.assets||[];
  const asset=assets.find(a=>a.name===`mythra-update-${version}.zip`)||assets.find(a=>/^mythra-update-.*\.zip$/.test(a.name));
  if(!asset)throw new Error('Release 中缺少在线更新包');
  return {tag:rel.tag_name,version,notes:rel.body||'',url:asset.browser_download_url,size:asset.size,publishedAt:rel.published_at};
}
function unzip(zipFile,dest){
  return new Promise((resolve,reject)=>{
    fs.mkdirSync(dest,{recursive:true});
    const q=s=>String(s).replace(/'/g,"''");
    const cmd=`Expand-Archive -LiteralPath '${q(zipFile)}' -DestinationPath '${q(dest)}' -Force`;
    execFile('powershell',['-NoProfile','-NonInteractive','-Command',cmd],{windowsHide:true},err=>err?reject(err):resolve());
  });
}
function sha256(file){return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
async function prepare(info,userDataDir){
  const root=path.join(userDataDir,'pending-update');
  fs.rmSync(root,{recursive:true,force:true});fs.mkdirSync(root,{recursive:true});
  const zipFile=path.join(root,'update.zip');
  await download(info.url,zipFile);
  try{
    const manifest=JSON.parse(fs.readFileSync(path.join(root,'update-manifest.json'),'utf8'));
    if(manifest.sha256&&manifest.sha256!==sha256(zipFile))throw new Error('更新包校验失败');
  }catch(e){if(String(e.message).includes('校验'))throw e;}
  const extracted=path.join(root,'app');
  await unzip(zipFile,extracted);
  if(!fs.existsSync(path.join(extracted,'version.json')))throw new Error('更新包内容不完整');
  fs.writeFileSync(path.join(root,'marker.json'),JSON.stringify({version:info.version,tag:info.tag,at:Date.now()},null,2));
  return root;
}
function copyTree(src,dest,{skipAssets=true}={}){
  for(const name of fs.readdirSync(src)){
    if(BINARY_FILE.test(name)||(skipAssets&&name==='assets'))continue;
    const s=path.join(src,name),d=path.join(dest,name),stat=fs.statSync(s);
    if(stat.isDirectory())copyTree(s,d,{skipAssets});
    else{fs.mkdirSync(path.dirname(d),{recursive:true});fs.copyFileSync(s,d);}
  }
}
function copyHotUpdateAssets(src,dest){
  for(const rel of normalizedAssetPaths()){
    const parts=rel.split('/'),s=path.join(src,...parts),d=path.join(dest,...parts);
    if(!fs.existsSync(s))continue;
    if(fs.statSync(s).isDirectory()){
      fs.rmSync(d,{recursive:true,force:true});
      copyTree(s,d,{skipAssets:false});
    }else{
      fs.mkdirSync(path.dirname(d),{recursive:true});
      fs.copyFileSync(s,d);
    }
  }
}
function installIfPending(userDataDir,appDir){
  const root=path.join(userDataDir,'pending-update'),markerFile=path.join(root,'marker.json');
  if(!fs.existsSync(markerFile))return null;
  const marker=JSON.parse(fs.readFileSync(markerFile,'utf8'));
  const extracted=path.join(root,'app');
  if(!fs.existsSync(path.join(extracted,'version.json')))throw new Error('更新包内容不完整');
  copyTree(extracted,appDir);
  copyHotUpdateAssets(extracted,appDir);
  fs.rmSync(root,{recursive:true,force:true});
  return marker;
}
module.exports={check,prepare,installIfPending,currentVersion,compareVersions,normalizeVersion,HOT_UPDATE_ASSET_PATHS,normalizedAssetPaths};
