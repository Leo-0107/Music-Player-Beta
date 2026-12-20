// Wave visualizer renderer. Loaded immediately after ui.js in the shared runtime scope.
function drawNewWaveVisualizer(ctx, width, height, dt, isPlaying, lowPerformance, now) {
      const v = drawWave._visualizerV4 || (drawWave._visualizerV4 = {
        history: [], lastSample: 0, peaks: null, particles: [], lastBass: 0,
        phase: 0, trails: [], spectrogram: [], burst: 0
      });
      const t = now * 0.001, cx = width * 0.5, cy = height * 0.5;
      const short = Math.min(width, height);
      const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
      const TAU = Math.PI * 2;
      const count = lowPerformance ? 36 : 72;

      updateWaveVisualizerAnalysis(isPlaying, now, lowPerformance);

      const lf = waveLeftOutputData?.length ? waveLeftOutputData : analyserData;
      const rf = waveRightOutputData?.length ? waveRightOutputData : lf;
      const sampleRate = audioCtx?.sampleRate || 44100;
      const nyquist = sampleRate * 0.5;
      const minFrequency = Math.min(20, nyquist * 0.01);
      const avgHz = (data, fromHz, toHz) => {
        if (!data?.length) return 0;
        const binHz = sampleRate / (data.length * 2);
        const lo = clamp(Math.floor(Math.max(0, fromHz) / binHz), 1, data.length - 1);
        const hi = clamp(Math.ceil(Math.min(nyquist, toHz) / binHz), lo + 1, data.length);
        let sum = 0;
        for (let i = lo; i < hi; i++) sum += (Number(data[i]) || 0) / 255;
        return sum / Math.max(1, hi - lo);
      };
      // 0〜1を20Hz〜Nyquistの対数周波数へ変換し、低音域の情報を確保する。
      const band = (p, channel, width = 1 / Math.max(1, count)) => {
        const p0 = clamp(p, 0, 1);
        const p1 = clamp(p + width, p0 + 0.0001, 1);
        const ratio = nyquist / minFrequency;
        const fromHz = minFrequency * Math.pow(ratio, p0);
        const toHz = minFrequency * Math.pow(ratio, p1);
        if (channel === "L") return avgHz(lf, fromHz, toHz);
        if (channel === "R") return avgHz(rf, fromHz, toHz);
        return (avgHz(lf, fromHz, toHz) + avgHz(rf, fromHz, toHz)) * 0.5;
      };
      const avgHzStereo = (fromHz, toHz) => (avgHz(lf, fromHz, toHz) + avgHz(rf, fromHz, toHz)) * 0.5;
      const sample = (data, p) => {
        if (!data?.length) return 0;
        const i = clamp(Math.floor(p * (data.length - 1)), 0, data.length - 1);
        return ((Number(data[i]) || 128) - 128) / 128;
      };
      const low = avgHzStereo(20, 250);
      const mid = avgHzStereo(250, 4000);
      const high = avgHzStereo(4000, nyquist);
      const energy = clamp((low + mid + high) / 3, 0, 1);
      const glow = lowPerformance ? 0 : 1;
      const drawBackground = (top, bottom) => {
        const g = ctx.createLinearGradient(0, 0, width, height);
        g.addColorStop(0, top); g.addColorStop(1, bottom);
        ctx.fillStyle = g; ctx.fillRect(0, 0, width, height);
      };
      const label = (s, color = "rgba(210,235,245,.34)") => {
        ctx.save(); ctx.font = "600 8px system-ui,sans-serif";
        ctx.textAlign = "left"; ctx.fillStyle = color; ctx.fillText(s, 10, 15); ctx.restore();
      };
      const smoothTrace = points => {
        if (!points?.length) return;
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length; i++) {
          const current = points[i], next = points[i + 1];
          if (next) {
            const midX = (current.x + next.x) * 0.5;
            const midY = (current.y + next.y) * 0.5;
            ctx.quadraticCurveTo(current.x, current.y, midX, midY);
          } else {
            ctx.lineTo(current.x, current.y);
          }
        }
      };
      const fillRoundedRect = (x, y, w, h, radius) => {
        ctx.beginPath();
        if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, w, h, radius);
        else ctx.rect(x, y, w, h);
        ctx.fill();
      };
      const glowLine = (path, color, lineWidth, blur = 12) => {
        ctx.save(); ctx.beginPath(); path();
        ctx.strokeStyle = color; ctx.lineWidth = lineWidth;
        ctx.lineCap = "round"; ctx.lineJoin = "round";
        ctx.shadowBlur = glow ? blur : 0; ctx.shadowColor = color; ctx.stroke(); ctx.restore();
      };
      const spectrumValue = (i, n, channel) => band(i / n, channel, 1 / Math.max(1, n));
      const pushHistory = () => {
        if (!isPlaying || now - v.lastSample < (lowPerformance ? 110 : 48)) return;
        const bins = lowPerformance ? 48 : 96;
        const row = new Float32Array(bins);
        const stereo = new Float32Array(bins * 2);
        for (let i = 0; i < bins; i++) {
          const p = i / bins;
          row[i] = band(p, undefined, 1 / bins);
          stereo[i] = band(p, "L", 1 / bins);
          stereo[bins + i] = band(p, "R", 1 / bins);
        }
        v.history.unshift(row);
        if (v.history.length > (lowPerformance ? 48 : 96)) v.history.length = lowPerformance ? 48 : 96;
        v.spectrogram.unshift(stereo);
        if (v.spectrogram.length > (lowPerformance ? 52 : 110)) v.spectrogram.length = lowPerformance ? 52 : 110;
        v.lastSample = now;
      };
      pushHistory();

      switch (state.waveMode) {
        case "3d": {
          drawBackground("#000000", "#000000");
          const rows = v.history, rowCount = lowPerformance ? 13 : 25, colCount = lowPerformance ? 24 : 48;
          const points = [];
          const spectrumGradient = ctx.createLinearGradient(0, 0, width, 0);
          spectrumGradient.addColorStop(0, "#16d9dc");
          spectrumGradient.addColorStop(.28, "#72f58a");
          spectrumGradient.addColorStop(.52, "#f1e879");
          spectrumGradient.addColorStop(.76, "#f06ebd");
          spectrumGradient.addColorStop(1, "#bd4cff");
          for (let r = 0; r < rowCount; r++) {
            const ri = Math.min(rows.length - 1, Math.floor(r * Math.max(1, rows.length - 1) / (rowCount - 1)));
            const row = rows[ri], line = [];
            for (let c = 0; c < colCount; c++) {
              const val = row ? row[Math.min(row.length - 1, Math.floor(c * (row.length - 1) / (colCount - 1)))] : 0;
              const x = (c / (colCount - 1) - .5) * width * .88;
              const depth = (r / (rowCount - 1) - .5) * height * .8;
              const y = val * height * .52;
              line.push(applyWaveView({x:cx + x,y,depth,fitScale:1},width,height));
            }
            points.push(line);
          }
          ctx.save();
          ctx.lineWidth = lowPerformance ? .65 : .9;
          ctx.strokeStyle = spectrumGradient;
          for (let r = 0; r < rowCount; r++) {
            ctx.beginPath();
            for (let col = 0; col < colCount; col++) {
              const p = points[r][col];
              if (!col) ctx.moveTo(p.x,p.y); else ctx.lineTo(p.x,p.y);
            }
            ctx.globalAlpha = .5 + (r / rowCount) * .35;
            ctx.stroke();
          }
          for (let col = 0; col < colCount; col++) {
            ctx.beginPath();
            for (let r = 0; r < rowCount; r++) {
              const p = points[r][col];
              if (!r) ctx.moveTo(p.x,p.y); else ctx.lineTo(p.x,p.y);
            }
            ctx.globalAlpha = .22 + (col / colCount) * .42;
            ctx.stroke();
          }
          ctx.restore();
          label("3D SPECTROGRAM  /  TIME × FREQUENCY"); break;
        }
        case "a1": {
          drawBackground("#020916","#02030b");
          const baseY=height*.72, rings=lowPerformance?10:17, maxR=Math.min(width*.47,height*.65);
          const floor=ctx.createLinearGradient(0,baseY-maxR,0,height);
          floor.addColorStop(0,"rgba(5,18,45,0)");floor.addColorStop(1,"rgba(5,20,42,.72)");
          ctx.fillStyle=floor;ctx.fillRect(0,baseY-maxR,width,height-baseY+maxR);
          for(let r=rings;r>=1;r--){
            const p=r/rings, radius=maxR*p;
            ctx.beginPath();ctx.ellipse(cx,baseY,radius,radius*.24,0,0,TAU);
            const hue=178+p*115;
            ctx.strokeStyle="hsla("+hue+",100%,"+(52+energy*20)+"%,"+(0.2+(1-p)*.62)+")";
            ctx.lineWidth=1.1+energy*1.2;ctx.shadowBlur=glow?10:0;ctx.shadowColor="hsla("+hue+",100%,65%,.8)";ctx.stroke();ctx.shadowBlur=0;
          }
          const bars=lowPerformance?56:112, span=width*.30;
          for(let i=0;i<bars;i++){
            const p=i/(bars-1), val=spectrumValue(i,bars), x=cx+(p-.5)*span;
            const h=val*height*(.22+energy*.38);
            const grad=ctx.createLinearGradient(0,baseY-h,0,baseY);
            grad.addColorStop(0,"rgba(235,255,255,1)");grad.addColorStop(.34,"rgba(100,245,255,.98)");grad.addColorStop(1,"rgba(150,70,255,.12)");
            ctx.fillStyle=grad;ctx.shadowBlur=glow?8:0;ctx.shadowColor="#7dfaff";
            ctx.fillRect(x,baseY-h,Math.max(1.2,span/bars*.72),h);ctx.shadowBlur=0;
          }
          ctx.strokeStyle="rgba(170,245,255,.55)";ctx.lineWidth=1;
          ctx.beginPath();ctx.moveTo(width*.12,baseY-height*.37);ctx.lineTo(width*.88,baseY-height*.37);ctx.stroke();
          const core=ctx.createRadialGradient(cx,baseY,1,cx,baseY,short*.12);
          core.addColorStop(0,"#fff");core.addColorStop(.12,"#b8ffff");core.addColorStop(.38,"rgba(50,220,255,.75)");core.addColorStop(1,"rgba(50,80,255,0)");
          ctx.fillStyle=core;ctx.beginPath();ctx.arc(cx,baseY,short*.12,0,TAU);ctx.fill();
          label("RESONANCE RINGS  /  LOW TO HIGH"); break;
        }
        case "a2": {
          drawBackground("#03040f","#07001b");
          const inner=short*.19, bars=lowPerformance?72:144, segmentCount=4;
          const segmentLength=short*.025, segmentGap=short*.011, segmentWidth=Math.max(2,short*.009);
          for(let i=0;i<bars;i++){
            const val=spectrumValue(i,bars), angle=i/bars*TAU-Math.PI/2;
            const activeSegments=Math.max(1,Math.ceil(val*segmentCount));
            const hue=(i/bars)*300+20;
            for(let seg=0;seg<activeSegments;seg++){
              const r=inner+seg*(segmentLength+segmentGap);
              ctx.save();ctx.translate(cx,cy);ctx.rotate(angle);
              ctx.fillStyle="hsla("+hue+",100%,"+(58+val*22-seg*2)+"%,"+(.58+val*.4)+")";
              ctx.shadowBlur=glow?7+val*8:0;ctx.shadowColor="hsla("+hue+",100%,65%,.9)";
              fillRoundedRect(-segmentWidth/2,-r-segmentLength,segmentWidth,segmentLength,segmentWidth*.48);
              ctx.restore();
            }
          }
          const core=ctx.createRadialGradient(cx-short*.025,cy-short*.03,2,cx,cy,inner*.92);
          core.addColorStop(0,"#1b36ff");core.addColorStop(.62,"#0626d6");core.addColorStop(1,"rgba(0,20,100,.8)");
          ctx.fillStyle=core;ctx.beginPath();ctx.arc(cx,cy,inner*.88,0,TAU);ctx.fill();
          ctx.strokeStyle="rgba(100,150,255,.2)";ctx.lineWidth=1;ctx.beginPath();ctx.arc(cx,cy,inner*.9,0,TAU);ctx.stroke();
          label("CHROMATIC RADIAL EQUALIZER"); break;
        }
        case "a3": {
          drawBackground("#03141c","#020b17");
          const radius=short*.24, points=lowPerformance?180:360;
          ctx.save();ctx.translate(cx,cy);
          for(let ring=0;ring<4;ring++){
            ctx.beginPath();ctx.ellipse(0,0,radius*(.72+ring*.13),radius*(.9+ring*.12),t*(ring%2?-.025:.02),0,TAU);
            ctx.strokeStyle="rgba(70,230,220,"+(0.2-ring*.035)+")";ctx.lineWidth=1;ctx.stroke();
          }
          const contour=[];
          for(let i=0;i<points;i++){
            const a=i/points*TAU, val=spectrumValue(i,points), wobble=1+val*.42+Math.sin(a*7+t*1.4)*.025;
            contour.push({x:Math.cos(a)*radius*wobble,y:Math.sin(a)*radius*1.18*wobble,val,a});
          }
          ctx.beginPath();contour.forEach((p,i)=>{if(!i)ctx.moveTo(p.x,p.y);else ctx.lineTo(p.x,p.y);});ctx.closePath();
          const orb=ctx.createRadialGradient(-radius*.28,-radius*.3,2,0,0,radius*1.5);
          orb.addColorStop(0,"rgba(125,255,235,.28)");orb.addColorStop(.55,"rgba(25,170,165,.13)");orb.addColorStop(1,"rgba(0,40,65,.02)");
          ctx.fillStyle=orb;ctx.fill();
          ctx.strokeStyle="rgba(80,255,226,.8)";ctx.lineWidth=1.2;ctx.shadowBlur=glow?15:0;ctx.shadowColor="#42ffe0";ctx.stroke();ctx.shadowBlur=0;
          const particleBands = v.particleBands?.length === count
            ? v.particleBands
            : (v.particleBands = new Float64Array(count));
          for (let i = 0; i < count; i++) particleBands[i] = spectrumValue(i, count);
          const particles=lowPerformance?220:420;
          for(let i=0;i<particles;i++){
            const a=i*2.399963+t*(i%2?.08:-.06), seed=(Math.sin(i*127.1)*43758.5)%1;
            const r=radius*(.08+Math.abs(seed)*.96), val=particleBands[i%count];
            const x=Math.cos(a)*r*(.65+val*.5),y=Math.sin(a)*r*1.12;
            const size=.5+(i%4)*.45+val*1.2;
            ctx.fillStyle="hsla("+(165+(i%70))+",100%,"+(62+val*28)+"%,"+(.25+val*.65)+")";
            ctx.fillRect(x,y,size,size);
          }
          const spokes=lowPerformance?72:144;
          for(let i=0;i<spokes;i++){
            const a=i/spokes*TAU, val=spokes===count?particleBands[i]:spectrumValue(i,spokes), r0=radius*1.34;
            const r1=r0+short*(.012+val*.055);
            ctx.strokeStyle="rgba(90,245,230,"+(.24+val*.62)+")";ctx.lineWidth=lowPerformance?1:1.25;
            ctx.beginPath();ctx.moveTo(Math.cos(a)*r0,Math.sin(a)*r0);ctx.lineTo(Math.cos(a)*r1,Math.sin(a)*r1);ctx.stroke();
          }
          for(let i=0;i<72;i++){
            const a=i/72*TAU, r=radius*1.62;
            ctx.strokeStyle="rgba(80,230,220,.4)";ctx.lineWidth=1;
            ctx.beginPath();ctx.arc(Math.cos(a)*r,Math.sin(a)*r,1.2,0,TAU);ctx.stroke();
          }
          ctx.restore();label("PARTICLE FIELD  /  STEREO ENERGY");break;
        }
        case "a4": {
          drawBackground("#080502","#100803");
          const rows=v.spectrogram, rowCount=lowPerformance?44:88, cols=rows[0]?rows[0].length/2:48;
          const gap=height*.035, paneH=(height-gap)*.5;
          const heat=(value)=> {
            const q=clamp(value*1.55,0,1);
            if(q<.25)return [35+q*500,8+q*110,0];
            if(q<.58)return [160+q*160,65+q*90,0];
            if(q<.82)return [255,155+(q-.58)*360,10];
            return [255,242+(q-.82)*70,110+(q-.82)*145];
          };
          for(let pane=0;pane<2;pane++){
            const top=pane*(paneH+gap);
            ctx.fillStyle="rgba(0,0,0,.42)";ctx.fillRect(0,top,width,paneH);
            for(let r=0;r<rowCount;r++){
              const row=rows[Math.min(rows.length-1,Math.floor(r/rowCount*Math.max(1,rows.length)))];
              if(!row)continue;
              for(let c=0;c<cols;c++){
                const val=row[pane*cols+c]||0, rgb=heat(val), x=c*width/cols, y=top+paneH-(r+1)*paneH/rowCount;
                const alpha=.12+val*.9;
                ctx.fillStyle="rgba("+rgb[0]+","+rgb[1]+","+rgb[2]+","+alpha+")";
                ctx.fillRect(x,y,width/cols+.55,paneH/rowCount+.5);
              }
            }
            ctx.strokeStyle="rgba(255,190,90,.16)";ctx.lineWidth=1;ctx.strokeRect(.5,top+.5,width-1,paneH-1);
            ctx.fillStyle="rgba(255,210,150,.4)";ctx.font="8px system-ui";ctx.fillText(pane===0?"LEFT  /  SPECTRUM HISTORY":"RIGHT  /  SPECTRUM HISTORY",8,top+11);
          }
          label("DUAL SPECTROGRAM  /  AMBER INTENSITY");break;
        }

        case "a5": {
          drawBackground("#020715","#02030c");
          const lanes=[
            {data:leftLevelData||waveTimeData,color:"#36dfff",amp:.34,phase:0},
            {data:rightLevelData||waveTimeData,color:"#f052d2",amp:.25,phase:1.7}
          ];
          for(let layer=4;layer>=0;layer--){
            for(const lane of lanes){
              const offset=(layer-2)*height*.055;
              glowLine(()=>{
                const points=[];
                for(let i=0;i<count*2;i++){
                  const p=i/(count*2-1), x=p*width;
                  const s=sample(lane.data,p);
                  const harmonic=Math.sin(p*TAU*2.4+t*1.8+lane.phase)*(.06+mid*.1);
                  const y=cy+offset-(s*height*lane.amp*(1+layer*.055)+harmonic*height);
                  points.push({x,y});
                }
                smoothTrace(points);
              },lane.color,layer===2?2.4:1.1,layer===2?20:8);
            }
          }
          for(let i=0;i<18;i++){
            const x=(i/17)*width, val=spectrumValue(i,18);
            ctx.strokeStyle="rgba(90,190,255,"+(.08+val*.18)+")";ctx.lineWidth=1;
            ctx.beginPath();ctx.moveTo(x,cy-height*.43);ctx.lineTo(x,cy+height*.43);ctx.stroke();
          }
          label("NEON STEREO WAVE  /  L + R");break;
        }

        case "a6": {
          drawBackground("#100607","#050208");
          const radius=short*.31, particles=lowPerformance?260:520;
          ctx.save();ctx.translate(cx,cy);
          ctx.beginPath();
          ctx.moveTo(0,-radius*1.42);ctx.lineTo(radius*1.42,0);ctx.lineTo(0,radius*1.42);ctx.lineTo(-radius*1.42,0);ctx.closePath();
          ctx.strokeStyle="rgba(255,135,90,.26)";ctx.lineWidth=1;ctx.stroke();
          ctx.beginPath();ctx.moveTo(-radius*1.42,0);ctx.lineTo(radius*1.42,0);ctx.moveTo(0,-radius*1.42);ctx.lineTo(0,radius*1.42);ctx.strokeStyle="rgba(255,150,105,.2)";ctx.stroke();
          for(let ring=0;ring<4;ring++){
            ctx.beginPath();ctx.ellipse(0,0,radius*(.38+ring*.2),radius*(.5+ring*.16),ring*.31+t*.015,0,TAU);
            ctx.strokeStyle="rgba(255,105,62,"+(.07+energy*.09)+")";ctx.lineWidth=1;ctx.stroke();
          }
          for(let i=0;i<particles;i++){
            const seed=Math.abs(Math.sin(i*127.1)*43758.5453)%1;
            const val=spectrumValue(i,particles);
            const angle=i*2.399963+t*(.08+seed*.14);
            const r=radius*(.035+seed*.9)*(.48+val*.72);
            const x=Math.cos(angle)*r*(.72+val*.55), y=Math.sin(angle)*r*(.9+mid*.25);
            const size=.55+seed*1.25+val*1.8;
            ctx.fillStyle="hsla("+(12+val*28)+",100%,"+(48+val*35)+"%,"+(.18+val*.68)+")";
            ctx.shadowBlur=glow?5+val*9:0;ctx.shadowColor="#ff7b35";
            ctx.fillRect(x-size/2,y-size/2,size,size);
          }
          ctx.restore();
          for(let side=0;side<2;side++){
            const x=side===0?width*.045:width*.955, direction=side===0?1:-1;
            for(let i=0;i<32;i++){
              const val=band(i/32,side===0?"L":"R",1/32), y=height*.18+i/31*height*.64;
              const len=4+val*13;
              ctx.strokeStyle="rgba(255,125,85,"+(.18+val*.55)+")";ctx.lineWidth=1.2;
              ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+direction*len,y);ctx.stroke();
            }
          }
          label("EMBER PARTICLE FIELD  /  STEREO ENERGY");break;
        }
        case "a7": {
          drawBackground("#04101b","#020610");
          const n=lowPerformance?24:42, baseY=height*.78, baseW=width*.76, depth=height*.55;
          ctx.save();
          const floor=ctx.createLinearGradient(0,baseY,0,height);
          floor.addColorStop(0,"rgba(10,65,90,.2)");floor.addColorStop(1,"rgba(0,5,15,0)");
          ctx.fillStyle=floor;ctx.fillRect(0,baseY,width,height-baseY);
          for(let k=0;k<7;k++){
            const y=baseY+(k/6)*height*.2;
            ctx.strokeStyle="rgba(55,210,220,"+(0.22-k*.025)+")";ctx.lineWidth=1;
            ctx.beginPath();ctx.moveTo(width*.06,y);ctx.lineTo(width*.94,y);ctx.stroke();
          }
          for(let i=0;i<=12;i++){
            const x=width*.12+i/12*width*.76;
            ctx.strokeStyle="rgba(45,185,210,.22)";ctx.beginPath();ctx.moveTo(cx+(x-cx)*.35,baseY-depth*.8);ctx.lineTo(x,height);ctx.stroke();
          }
          for(let i=0;i<n;i++){
            const val=spectrumValue(i,n), p=i/(n-1), x=width*.12+p*baseW;
            const barW=baseW/n*.62, h=height*(.05+val*.5), perspective=.55+p*.45, totalH=h*perspective;
            const hue=185+p*170, segmentCount=10, segmentGap=height*.008, segmentH=Math.max(2,height*.028);
            const active=Math.max(1,Math.min(segmentCount,Math.ceil(totalH/(segmentH+segmentGap))));
            for(let seg=0;seg<active;seg++){
              const y=baseY-(seg+1)*segmentH-seg*segmentGap;
              if(y<baseY-totalH)continue;
              const light=78-seg*3.5;
              ctx.fillStyle="hsla("+hue+",100%,"+light+"%,.98)";
              ctx.shadowBlur=glow&&seg===active-1?9:0;ctx.shadowColor="hsla("+hue+",100%,70%,.8)";
              fillRoundedRect(x,y,barW,segmentH,Math.min(barW,segmentH)*.22);
              ctx.fillStyle="hsla("+hue+",100%,75%,.12)";
              ctx.fillRect(x,baseY+(seg*(segmentH+segmentGap)),barW,segmentH*.55);
            }
            ctx.shadowBlur=0;
          }
          ctx.restore();label("PERSPECTIVE SPECTRUM  /  RGB BARS");break;
        }
        case "a8": {
          drawBackground("#080d1c","#030817");
          const lanes=[
            {data:leftLevelData||waveTimeData,y:height*.29,color:"#ffd52a",name:"L"},
            {data:rightLevelData||waveTimeData,y:height*.73,color:"#ffd52a",name:"R"}
          ];
          for(const lane of lanes){
            ctx.fillStyle="rgba(255,255,255,.025)";ctx.fillRect(0,lane.y-height*.18,width,height*.36);
            ctx.strokeStyle="rgba(150,180,210,.12)";ctx.lineWidth=1;
            ctx.beginPath();ctx.moveTo(0,lane.y);ctx.lineTo(width,lane.y);ctx.stroke();
            const points=[];
            for(let i=0;i<count*2;i++){
              const p=i/(count*2-1), x=p*width, s=sample(lane.data,p);
              const envelope=.25+Math.abs(s)*.75;
              points.push({x,y:lane.y-s*height*(.09+energy*.12)*envelope});
            }
            ctx.beginPath();ctx.moveTo(points[0].x,lane.y);
            smoothTrace(points);
            ctx.lineTo(width,lane.y);ctx.closePath();
            const fill=ctx.createLinearGradient(0,lane.y-height*.2,0,lane.y+height*.2);
            fill.addColorStop(0,"rgba(255,220,50,.12)");fill.addColorStop(.5,"rgba(255,205,30,.62)");fill.addColorStop(1,"rgba(255,220,50,.12)");
            ctx.fillStyle=fill;ctx.fill();
            glowLine(()=>smoothTrace(points),lane.color,2.2,9);
            ctx.fillStyle="rgba(255,220,75,.55)";ctx.font="600 9px system-ui";ctx.fillText(lane.name,8,lane.y-height*.12);
          }
          const centerX=width*.5, impulse=clamp(low*.85+mid*.25,0,1);
          const spikeW=Math.max(12,width*.065);
          const green=ctx.createLinearGradient(centerX-spikeW,0,centerX+spikeW,0);
          green.addColorStop(0,"rgba(255,215,35,0)");green.addColorStop(.5,"rgba(120,255,45,.8)");green.addColorStop(1,"rgba(255,215,35,0)");
          ctx.fillStyle=green;ctx.fillRect(centerX-spikeW,height*.1,spikeW*2,height*.8);
          for(const lane of lanes){
            const s=sample(lane.data,.5);
            ctx.beginPath();ctx.moveTo(centerX-spikeW,lane.y);ctx.lineTo(centerX,lane.y-s*height*(.13+impulse*.05));ctx.lineTo(centerX+spikeW,lane.y);
            ctx.strokeStyle="rgba(100,255,70,.9)";ctx.lineWidth=2.5;ctx.stroke();
          }
          label("DUAL CHANNEL OSCILLOSCOPE");break;
        }
        default: {
          drawBackground("#02060c","#03010a");
          const rows=v.history, rowCount=lowPerformance?13:25, colCount=lowPerformance?24:48;
          for(let r=0;r<rowCount;r++){
            const row=rows[Math.min(rows.length-1,Math.floor(r/rowCount*Math.max(1,rows.length)))];
            if(!row)continue;
            ctx.beginPath();
            for(let c=0;c<colCount;c++){
              const x=c/(colCount-1)*width, y=height*.85-row[c/(colCount-1)* (row.length-1)|0]*height*.5-r*height*.012;
              if(!c)ctx.moveTo(x,y);else ctx.lineTo(x,y);
            }
            ctx.strokeStyle="rgba(50,240,190,.4)";ctx.lineWidth=1;ctx.stroke();
          }
          break;
        }
      }
    }
