// Remake the app assets from the original SVG sources with the installed browser.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { deflateSync, inflateSync, crc32 } from "node:zlib";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = name => readFileSync(path.join(root,"ui/src/shared/brand",name+".svg"),"utf8");
export const sizes = [16,24,32,48,64,128,256];
export function ico(pngs) {
  const header=Buffer.alloc(6); header.writeUInt16LE(1,2);header.writeUInt16LE(sizes.length,4);
  let offset=6+16*sizes.length;
  const entries=sizes.map((size,i)=>{const e=Buffer.alloc(16);e[0]=e[1]=size===256?0:size;e.writeUInt16LE(1,4);e.writeUInt16LE(32,6);e.writeUInt32LE(pngs[i].length,8);e.writeUInt32LE(offset,12);offset+=pngs[i].length;return e;});
  return Buffer.concat([header,...entries,...pngs]);
}
export async function makeBrand() {
  const browser=await chromium.launch({channel:"msedge",headless:true});
  const outputs=[];
  const save=(name,bytes)=>{const file=path.join(root,name);mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,bytes);outputs.push(name);};
  try {
    const page=await browser.newPage({deviceScaleFactor:1});
    await page.route("**/*",route=>route.abort());
    async function png(svg,width,height=width) {
      const data=await page.evaluate(async({svg,width,height})=>{
        const image=new Image();image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);await image.decode();
        const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;canvas.getContext('2d').drawImage(image,0,0,width,height);return canvas.toDataURL('image/png').split(',')[1];
      },{svg,width,height});
      const original=Buffer.from(data,'base64'),chunks=[],image=[];
      for(let offset=8;offset<original.length;){
        const length=original.readUInt32BE(offset),type=original.toString('ascii',offset+4,offset+8),chunk=original.subarray(offset,offset+length+12);
        if(type==='IDAT')image.push(chunk.subarray(8,-4));else chunks.push(chunk);
        offset+=length+12;
      }
      const compressed=deflateSync(inflateSync(Buffer.concat(image)),{level:9}),chunk=Buffer.alloc(compressed.length+12);
      chunk.writeUInt32BE(compressed.length);chunk.write('IDAT',4);compressed.copy(chunk,8);chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),chunk.length-4);
      return Buffer.concat([original.subarray(0,8),...chunks.slice(0,-1),chunk,chunks.at(-1)]);
    }
    for(const off of [false,true]) {
      const images=[];
      for(const size of sizes) images.push(await png(source(size<=24?(off?"icon-small-off":"icon-small"):(off?"icon-off":"icon")),size));
      for(const folder of ["desktop/assets","web/icons"])save(folder+"/"+(off?"tavi-off.ico":"tavi.ico"),ico(images));
    }
    for(const [name,size,svg] of [["icon-192.png",192,"icon"],["icon-512.png",512,"icon"],["maskable-512.png",512,"icon-maskable"],["apple-touch-icon.png",180,"icon-maskable"],["favicon.png",16,"icon-small"]])save("ui/public/icons/"+name,await png(source(svg),size));
    save("ui/public/icons/favicon.svg",source("icon-small"));
    const tab=[];for(const size of sizes)tab.push(await png(source(size<=24?"icon-small":"icon"),size));
    save("ui/public/icons/favicon.ico",ico(tab));
    // Existing splash dimensions remain the same for each phone.
    for(const name of readdirSync(path.join(root,"ui/public/icons")).filter(n=>/^splash-.*\.png$/.test(n))) {
      const old=readFileSync(path.join(root,"ui/public/icons",name)),w=old.readUInt32BE(16),h=old.readUInt32BE(20);
      const mark=source("mark").replace(/<svg[^>]*>|<\/svg>/g,""),word=source("wordmark-line").replace(/<svg[^>]*>|<\/svg>/g,"");
      const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+w+' '+h+'"><rect width="'+w+'" height="'+h+'" fill="#17181D"/><g transform="translate('+w*.17+' '+h*.32+') scale('+w*.002+')">'+mark+'</g><g transform="translate('+w*.23+' '+h*.52+') scale('+w*.002+')">'+word+'</g></svg>';
      save("ui/public/icons/"+name,await png(svg,w,h));
    }
    for(const name of ["mark","mark-small","wordmark","wordmark-light","wordmark-line","wordmark-line-light","family","sticker","banner-dark","banner-light"]) {
      const svg=source(name);save("public/docs/pictures/brand/"+name+".svg",svg);
      const box=svg.match(/viewBox="([\d .-]+)"/)[1].split(" ").map(Number);
      const width=name.startsWith("banner")?1440:name==="family"?1100:660,height=Math.round(width*box[3]/box[2]);
      save("public/docs/pictures/brand/"+name+".png",await png(svg,width,height));
    }
    const startFile=path.join(root,"desktop/starting.html");
    let start=readFileSync(startFile,"utf8");
    start=start.replace(/<svg class="brand-start-mark"[\s\S]*?<\/svg>/,source("mark").trim().replace("<svg ",'<svg class="brand-start-mark" aria-hidden="true" '));
    start=start.replace(/<svg class="brand-start"[\s\S]*?<\/svg>/,source("wordmark").trim().replace("<svg ",'<svg class="brand-start" aria-label="Tavi" ').replaceAll("#F4E7D9","currentColor"));
    writeFileSync(startFile,start);
    console.log("Remade "+outputs.length+" brand assets.");
    return outputs;
  } finally {await browser.close();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await makeBrand();
