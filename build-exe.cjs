'use strict';
// 将源码打包为 Windows x64 EXE（绿色目录，双击 EXE 直接启动桌宠）。
// 发布包使用非 asar 目录，便于通过 GitHub Releases 在线热更新应用文件。
// 用法：npm run dist
const {packager}=require('@electron/packager');
const fs=require('fs'),path=require('path'),crypto=require('crypto'),{execFileSync}=require('child_process');

const ELECTRON_VERSION='39.8.10';
const APP_VERSION='0.2.7';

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
function makeUpdateZip(appDir,outDir){
  const zipFile=path.join(outDir,`mythra-update-${APP_VERSION}.zip`);
  try{fs.unlinkSync(zipFile);}catch{}
  const q=s=>String(s).replace(/'/g,"''");
  // 只打包运行时文件：排除 .github / 构建脚本 / 开发说明，避免把发布流程文件下发到客户端。
  const js=`
    $src='${q(appDir)}'
    $stage=Join-Path $env:TEMP 'mythra-update-stage'
    if(Test-Path $stage){Remove-Item -Recurse -Force $stage}
    New-Item -ItemType Directory -Path $stage | Out-Null
    Get-ChildItem -LiteralPath $src | Where-Object { $_.Name -notin @('.github','.gitignore','build-exe.cjs','package-lock.json','assets') } | ForEach-Object {
      Copy-Item -LiteralPath $_.FullName -Destination $stage -Recurse
    }
    Compress-Archive -Path (Join-Path $stage '*') -DestinationPath '${q(zipFile)}' -Force
    Remove-Item -Recurse -Force $stage
  `;
  execFileSync('powershell',['-NoProfile','-NonInteractive','-Command',js],{windowsHide:true});
  const manifest={version:APP_VERSION,file:path.basename(zipFile),sha256:sha256(zipFile),size:fs.statSync(zipFile).size};
  fs.writeFileSync(path.join(outDir,'update-manifest.json'),JSON.stringify(manifest,null,2));
  return manifest;
}

(async()=>{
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
  const releaseZip=path.join(out,`MythraDesktopPet-${APP_VERSION}-win32-x64.zip`);
  try{fs.unlinkSync(releaseZip);}catch{}
  execFileSync('tar.exe',['-a','-cf',releaseZip,'-C',out,'MythraDesktopPet-win32-x64'],{windowsHide:true});
  console.log('打包完成：'+path.join(out,'MythraDesktopPet-win32-x64','MythraDesktopPet.exe'));
  console.log('在线更新包：'+path.join(out,manifest.file)+' ('+manifest.size+' bytes)');
  console.log('发布包：'+releaseZip+' ('+fs.statSync(releaseZip).size+' bytes)');
})().catch(e=>{console.error('打包失败：'+e.message);process.exit(1);});
