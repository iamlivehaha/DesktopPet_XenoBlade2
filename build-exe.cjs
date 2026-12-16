'use strict';
// 将源码打包为 Windows x64 EXE（绿色目录，双击 EXE 直接启动桌宠）。
// 发布包使用非 asar 目录，便于通过 GitHub Releases 在线热更新应用文件。
// 用法：npm run dist
const {packager}=require('@electron/packager');
const fs=require('fs'),path=require('path'),crypto=require('crypto'),{execFileSync}=require('child_process');
const {normalizedAssetPaths}=require('./updater.cjs');

const ELECTRON_VERSION='39.8.10';
const APP_VERSION='0.2.12';

function findCachedElectronZip(){
  // electron-builder / @electron/get 的默认下载缓存目录。命中时离线打包，
  // 避免网络不通时卡在下载；其他机器无缓存时仍交给 packager 联网获取。
  const roots=[
    process.env.ELECTRON_CACHE,
    path.join(process.env.LOCALAPPDATA||'', 'electron', 'Cache'),
    path.join(process.env.USERPROFILE||'', '.electron'),
    path.join(process.env.HOME||'', '.electron')
  ].filter(Boolean);
  const zipName='electron-v'+ELECTRON_VERSION+'-win32-x64.zip';
  for(const root of roots){
    for(const dir of [root, path.join(root,'v'+ELECTRON_VERSION)]){
      const p=path.join(dir,zipName);
      try{if(fs.statSync(p).size>1024*1024)return dir;}catch{}
    }
  }
  return null;
}
function sha256(file){return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
function copyTree(src,dest){
  fs.mkdirSync(dest,{recursive:true});
  for(const name of fs.readdirSync(src)){
    const s=path.join(src,name),d=path.join(dest,name),stat=fs.statSync(s);
    if(stat.isDirectory())copyTree(s,d);
    else fs.copyFileSync(s,d);
  }
}
function makeUpdateZip(appDir,outDir){
  const zipFile=path.join(outDir,`mythra-update-${APP_VERSION}.zip`);
  try{fs.unlinkSync(zipFile);}catch{}
  const q=s=>String(s).replace(/'/g,"''");
  const stage=fs.mkdtempSync(path.join(outDir,'mythra-update-stage-'));
  const excluded=new Set(['.github','.gitignore','build-exe.cjs','package-lock.json','assets','dist','dist-pack','qa','.git','node_modules']);
  try{
    // 只打包运行时文件；美术资源按 updater.cjs 的白名单单独加入，保留 assets/ 层级。
    for(const name of fs.readdirSync(appDir)){
      if(excluded.has(name))continue;
      const s=path.join(appDir,name),d=path.join(stage,name),stat=fs.statSync(s);
      if(stat.isDirectory())copyTree(s,d);
      else fs.copyFileSync(s,d);
    }
    for(const rel of normalizedAssetPaths()){
      const parts=rel.split('/'),s=path.join(appDir,...parts),d=path.join(stage,...parts);
      if(!fs.existsSync(s))throw new Error('热更美术资源缺失：'+rel);
      fs.mkdirSync(path.dirname(d),{recursive:true});
      if(fs.statSync(s).isDirectory())copyTree(s,d);
      else fs.copyFileSync(s,d);
    }
    execFileSync('powershell',['-NoProfile','-NonInteractive','-Command',`Compress-Archive -Path (Join-Path '${q(stage)}' '*') -DestinationPath '${q(zipFile)}' -Force`],{windowsHide:true,timeout:300000});
  }finally{
    fs.rmSync(stage,{recursive:true,force:true});
  }
  const manifest={version:APP_VERSION,file:path.basename(zipFile),sha256:sha256(zipFile),size:fs.statSync(zipFile).size};
  fs.writeFileSync(path.join(outDir,'update-manifest.json'),JSON.stringify(manifest,null,2));
  return manifest;
}

module.exports={makeUpdateZip,APP_VERSION};
if(require.main===module)(async()=>{
  const out=path.join(__dirname,'dist');
  const zipDir=findCachedElectronZip();
  if(zipDir)console.log('使用本地 Electron 缓存：'+zipDir);
  await packager({
    dir:__dirname,
    name:'MythraDesktopPet',
    appVersion:APP_VERSION,
    electronVersion:ELECTRON_VERSION,
    platform:'win32',
    arch:'x64',
    ...(zipDir?{electronZipDir:zipDir}:{}),
    out,
    overwrite:true,
    prune:true,
    asar:false,
    ignore:[
      /(^|\/)(dist|dist-pack|qa|\.git|node_modules)(\/|$)/,
      /^_verify_/,
      /^_pack\.cjs$/,
      /^_contact_sheet/
    ]
  });
  const appDir=path.join(out,'MythraDesktopPet-win32-x64','resources','app');
  fs.writeFileSync(path.join(appDir,'version.json'),JSON.stringify({version:APP_VERSION},null,2));
  const manifest=makeUpdateZip(appDir,out);
  console.log('打包完成：'+path.join(out,'MythraDesktopPet-win32-x64','MythraDesktopPet.exe'));
  console.log('在线更新包：'+path.join(out,manifest.file)+' ('+manifest.size+' bytes)');
})().catch(e=>{console.error('打包失败：'+e.message);process.exit(1);});
