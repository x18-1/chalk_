import type { StandalonePlayerStrings } from "@openmaic/exporter/html";

export const DEFAULT_STANDALONE_STRINGS: StandalonePlayerStrings = {
  previous: "上一页",
  next: "下一页",
  scenes: "目录",
  fullscreen: "全屏",
  exitFullscreen: "退出全屏",
  emptyClassroom: "暂无可播放的课堂页面",
  unsupportedScene: "当前离线播放器暂不支持此页面类型",
  interactiveTitle: "互动实验",
  interactiveMoreBelow: "向下滚动查看更多互动内容",
  videoUnavailable: "视频资源暂不可用",
  quizSubmit: "提交答案",
  quizRetry: "重新作答",
  quizScore: "得分",
  quizCorrect: "回答正确",
  quizIncorrect: "回答有误",
  quizCorrectAnswer: "正确答案",
  quizExplanation: "解析",
  quizReferenceAnswer: "参考答案",
  quizNoReferenceAnswer: "暂无参考答案",
  quizAnswerPlaceholder: "请输入你的作答",
  quizMultipleHint: "本题为多选题",
  pblScenario: "情境背景",
  pblGoal: "学习目标",
  pblYourRole: "你的角色",
  pblCharacters: "参与角色",
  pblLearningObjective: "核心知识点",
  pblMilestones: "阶段里程碑",
  pblOnlineOnly: "项目式课堂需在在线版 Chalk 中体验",
  pblContinueOnline: "在线打开课堂",
  play: "播放讲解",
  pause: "暂停讲解",
  playbackStart: "开始播放",
  playbackContinue: "继续播放",
  captions: "字幕",
  discussionTitle: "课堂讨论",
  discussionContinueOnline: "在 Chalk 中继续讨论",
  discussionDismiss: "继续观看",
  linkedFilesUnavailable: "请先完整解压压缩包，再打开 classroom.html 观看媒体资源。",
  scriptRequired: "请在支持 JavaScript 的现代浏览器中打开此离线课堂文件。",
  startFailed: "离线课堂播放器启动失败，请确认文件完整后重试。",
};

export const STANDALONE_PLAYER_STYLE = `
*{box-sizing:border-box}
html,body{margin:0;padding:0;height:100%;background:#f7f4ef;color:#2b2926;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif}
.cp-shell{display:grid;grid-template-rows:52px 1fr 56px;height:100vh;width:100vw;overflow:hidden}
.cp-header{display:flex;align-items:center;justify-content:space-between;padding:0 16px;background:#fffdf9;border-bottom:1px solid #ddd6ce;gap:12px}
.cp-title{display:flex;align-items:center;gap:10px;min-width:0}
.cp-badge{padding:2px 8px;border-radius:999px;background:#fdf3ed;border:1px solid #ecd3c7;color:#a94f32;font-size:11px;font-weight:600;flex:none}
.cp-title h1{margin:0;font:600 15px/1.2 Georgia,"Noto Serif SC",serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cp-meta{font-size:12px;color:#6d655f;flex:none;font-variant-numeric:tabular-nums}
.cp-body{display:grid;grid-template-columns:220px 1fr;min-height:0;overflow:hidden}
.cp-body.cp-rail-hidden{grid-template-columns:1fr}
.cp-rail{background:#fffdf9;border-right:1px solid #ddd6ce;overflow-y:auto;padding:10px 8px;display:flex;flex-direction:column;gap:4px}
.cp-rail-btn{display:flex;align-items:center;gap:8px;width:100%;padding:8px 10px;border:1px solid transparent;border-radius:8px;background:transparent;color:#2b2926;font:inherit;font-size:12px;text-align:left;cursor:pointer}
.cp-rail-btn:hover{background:#f7f4ef}
.cp-rail-btn.active{background:#fdf3ed;border-color:#ecd3c7;color:#a94f32;font-weight:600}
.cp-rail-idx{width:20px;font-size:11px;color:#6d655f;font-variant-numeric:tabular-nums;flex:none}
.cp-rail-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cp-stage{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px;overflow:hidden;background:#f7f4ef}
.cp-slide-wrap{position:relative;width:min(100%,960px);aspect-ratio:16/9;background:#fffdf9;border:1px solid #ddd6ce;border-radius:12px;box-shadow:0 8px 24px rgba(43,41,38,.05);overflow:hidden}
.cp-slide-inner{position:absolute;top:0;left:0;width:1000px;height:562.5px;transform-origin:top left;overflow:hidden}
.cp-el{position:absolute;box-sizing:border-box}
.cp-el p,.cp-el ul,.cp-el ol,.cp-el h1,.cp-el h2,.cp-el h3{margin:0}
.cp-el p+p{margin-top:.28em}
.cp-el-text{overflow:hidden;word-break:break-word;line-height:1.25}
.cp-el-latex{display:flex;align-items:center;justify-content:center;overflow:hidden}
.cp-slide-inner .katex:has(.katex-mathml) .katex-html{display:none}
.cp-slide-inner .katex-mathml{display:inline-block}
.cp-slide-inner math{font-size:1.04em}
.cp-el-table{border-collapse:collapse;width:100%;height:100%;font-size:13px;background:#fff}
.cp-el-table td{border:1px solid #d5cdc3;padding:6px 8px;vertical-align:middle}
.cp-el-code{margin:0;padding:12px;height:100%;overflow:auto;border-radius:8px;background:#23211f;color:#f7f4ef;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
.cp-spotlight{position:absolute;inset:0;pointer-events:none;z-index:20;transition:opacity 180ms ease}
.cp-highlight-ring{position:absolute;pointer-events:none;z-index:21;border:3px solid #c15f3c;border-radius:8px;transition:all 180ms ease}
.cp-subtitle{position:absolute;left:50%;bottom:16px;transform:translateX(-50%);max-width:min(88%,760px);padding:8px 16px;border-radius:999px;background:rgba(43,41,38,.9);color:#fffdf9;font-size:13px;line-height:1.45;text-align:center;z-index:30}
.cp-iframe{width:min(100%,960px);height:min(100%,600px);border:1px solid #ddd6ce;border-radius:12px;background:#fff}
.cp-quiz{width:min(100%,760px);max-height:100%;overflow-y:auto;background:#fffdf9;border:1px solid #ddd6ce;border-radius:12px;padding:20px 24px}
.cp-quiz h2{margin:0 0 14px;font:600 18px/1.3 Georgia,serif}
.cp-quiz-q{padding:14px 0;border-top:1px solid #ebe6df}
.cp-quiz-q:first-of-type{border-top:0}
.cp-quiz-opt{display:flex;align-items:flex-start;gap:8px;margin:6px 0;cursor:pointer}
.cp-quiz-feedback{margin-top:8px;font-size:12px;color:#42604a}
.cp-quiz-feedback.wrong{color:#a94f32}
.cp-footer{display:flex;align-items:center;justify-content:center;gap:8px;padding:0 16px;background:#fffdf9;border-top:1px solid #ddd6ce}
.cp-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;padding:0 12px;border:1px solid #ddd6ce;border-radius:7px;background:#fffdf9;color:#2b2926;font:inherit;font-size:12px;font-weight:500;cursor:pointer}
.cp-btn:hover:not(:disabled){border-color:#c15f3c;color:#a94f32}
.cp-btn:disabled{opacity:.45;cursor:not-allowed}
.cp-btn.primary{background:#2b2926;border-color:#2b2926;color:#fffdf9}
.cp-btn.primary:hover:not(:disabled){background:#c15f3c;border-color:#c15f3c;color:#fffdf9}
@media(max-width:860px){.cp-body{grid-template-columns:1fr}.cp-rail{display:none}}
`;

export const STANDALONE_PLAYER_SCRIPT = `(function(){
  function byId(id){return document.getElementById(id);}
  function parseJsonNode(id){var n=byId(id);if(!n)return null;try{return JSON.parse(n.textContent||"null");}catch(e){return null;}}
  var root=byId("openmaic-player");
  var manifest=parseJsonNode("openmaic-classroom");
  var config=parseJsonNode("openmaic-player-config")||{strings:{}};
  var mediaTable=parseJsonNode("openmaic-media")||{};
  var strings=config.strings||{};
  document.querySelectorAll(".openmaic-fallback").forEach(function(n){n.remove();});
  if(!root||!manifest||!Array.isArray(manifest.scenes)||manifest.scenes.length===0){
    if(root)root.innerHTML='<div style="padding:32px;text-align:center;color:#514c47">'+(strings.emptyClassroom||"Empty classroom")+'</div>';
    return;
  }

  var blobUrlCache={};
  function resolveMediaUrl(key){
    if(!key)return "";
    if(/^data:|^blob:/i.test(key))return key;
    var entry=mediaTable[key];
    if(!entry)return key;
    if(entry.src)return entry.src;
    if(entry.embedded){
      if(blobUrlCache[key])return blobUrlCache[key];
      var block=byId(entry.embedded);
      if(!block)return "";
      try{
        var bin=atob((block.textContent||"").trim());
        var bytes=new Uint8Array(bin.length);
        for(var i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
        var url=URL.createObjectURL(new Blob([bytes],{type:entry.mimeType||"application/octet-stream"}));
        blobUrlCache[key]=url;
        return url;
      }catch(e){return "";}
    }
    return key;
  }

  var scenes=manifest.scenes.slice().sort(function(a,b){return (a.order||0)-(b.order||0);});
  var sceneIdx=0;
  var actionIdx=-1;
  var playing=false;
  var railVisible=true;
  var activeSubtitle="";
  var activeHighlight=null;
  var timerId=null;
  var activeAudio=null;

  function stopPlayback(){
    playing=false;
    if(timerId){clearTimeout(timerId);timerId=null;}
    if(activeAudio){try{activeAudio.pause();}catch(e){}activeAudio=null;}
    if(window.speechSynthesis){try{window.speechSynthesis.cancel();}catch(e){}}
    updateControls();
  }

  function el(tag,cls,text){
    var node=document.createElement(tag);
    if(cls)node.className=cls;
    if(text!==undefined&&text!==null)node.textContent=String(text);
    return node;
  }

  var shell=el("div","cp-shell");
  var header=el("header","cp-header");
  var titleWrap=el("div","cp-title");
  titleWrap.appendChild(el("span","cp-badge","Chalk 离线课堂"));
  titleWrap.appendChild(el("h1","",manifest.stage&&manifest.stage.name||"Chalk Classroom"));
  var meta=el("span","cp-meta","");
  header.appendChild(titleWrap);
  header.appendChild(meta);

  var body=el("div","cp-body");
  var rail=el("nav","cp-rail");
  rail.setAttribute("aria-label",strings.scenes||"目录");
  var stage=el("main","cp-stage");
  body.appendChild(rail);
  body.appendChild(stage);

  var footer=el("footer","cp-footer");
  var btnRail=el("button","cp-btn",strings.scenes||"目录");
  var btnPrev=el("button","cp-btn",strings.previous||"上一页");
  var btnPlay=el("button","cp-btn primary",strings.play||"播放讲解");
  var btnNext=el("button","cp-btn",strings.next||"下一页");
  footer.appendChild(btnRail);
  footer.appendChild(btnPrev);
  footer.appendChild(btnPlay);
  footer.appendChild(btnNext);

  shell.appendChild(header);
  shell.appendChild(body);
  shell.appendChild(footer);
  root.appendChild(shell);

  function renderSlideScene(scene){
    var canvas=(scene.content&&scene.content.canvas)||{};
    var vw=canvas.viewportSize||1000;
    var vr=canvas.viewportRatio||0.5625;
    var vh=vw*vr;
    var wrap=el("div","cp-slide-wrap");
    wrap.style.aspectRatio=vw+" / "+vh;
    var inner=el("div","cp-slide-inner");
    inner.style.width=vw+"px";
    inner.style.height=vh+"px";
    var bg=canvas.background;
    if(typeof bg==="string"){inner.style.background=bg;}
    else if(bg&&bg.type==="solid"&&bg.color){inner.style.background=bg.color;}
    else if(bg&&bg.type==="image"&&bg.image&&bg.image.src){
      inner.style.backgroundImage='url("'+resolveMediaUrl(bg.image.src)+'")';
      inner.style.backgroundSize="cover";
    }

    var elements=Array.isArray(canvas.elements)?canvas.elements:[];
    elements.forEach(function(item){
      if(!item||typeof item!=="object")return;
      var box=el("div","cp-el");
      if(item.id)box.setAttribute("data-element-id",item.id);
      box.style.left=(item.left||0)+"px";
      box.style.top=(item.top||0)+"px";
      if(item.width)box.style.width=item.width+"px";
      if(item.height)box.style.height=item.height+"px";
      if(item.rotate)box.style.transform="rotate("+item.rotate+"deg)";

      if(item.type==="text"){
        box.classList.add("cp-el-text");
        if(item.defaultColor)box.style.color=item.defaultColor;
        if(item.defaultFontName)box.style.fontFamily=item.defaultFontName;
        box.innerHTML=typeof item.content==="string"?item.content:"";
      }else if(item.type==="latex"){
        box.classList.add("cp-el-latex");
        if(item.color)box.style.color=item.color;
        if(item.html){box.innerHTML=item.html;}
        else{box.textContent=item.latex||"";}
      }else if(item.type==="shape"){
        box.style.background=item.fill||"transparent";
        if(item.outline&&item.outline.width){
          box.style.border=item.outline.width+"px "+(item.outline.style||"solid")+" "+(item.outline.color||"#2b2926");
        }
        box.style.borderRadius=item.pathFormula==="circle"?"50%":"8px";
        if(item.text&&item.text.content){
          box.style.display="flex";box.style.alignItems="center";box.style.justifyContent="center";box.style.padding="8px";
          box.innerHTML=item.text.content;
        }
      }else if(item.type==="image"&&item.src){
        var img=document.createElement("img");
        img.src=resolveMediaUrl(item.src);
        img.alt=item.name||"";
        img.style.width="100%";img.style.height="100%";img.style.objectFit="contain";
        box.appendChild(img);
      }else if(item.type==="video"&&(item.src||item.mediaRef)){
        var video=document.createElement("video");
        video.src=resolveMediaUrl(item.mediaRef||item.src);
        if(item.poster)video.poster=resolveMediaUrl(item.poster);
        video.controls=true;video.playsInline=true;
        video.style.width="100%";video.style.height="100%";video.style.objectFit="contain";
        box.appendChild(video);
      }else if(item.type==="table"&&Array.isArray(item.data)){
        var tbl=el("table","cp-el-table");
        item.data.forEach(function(row){
          var tr=document.createElement("tr");
          (Array.isArray(row)?row:[]).forEach(function(cell){
            var td=document.createElement("td");
            td.textContent=typeof cell==="string"?cell:(cell&&cell.text)||"";
            if(cell&&cell.colspan>1)td.colSpan=cell.colspan;
            if(cell&&cell.rowspan>1)td.rowSpan=cell.rowspan;
            tr.appendChild(td);
          });
          tbl.appendChild(tr);
        });
        box.appendChild(tbl);
      }else if(item.type==="code"){
        var pre=el("pre","cp-el-code",typeof item.code==="string"?item.code:Array.isArray(item.lines)?item.lines.map(function(l){return l.content||"";}).join("\\n"):"");
        box.appendChild(pre);
      }else if(item.type==="line"){
        var svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
        svg.setAttribute("style","overflow:visible;width:100%;height:100%");
        var ln=document.createElementNS("http://www.w3.org/2000/svg","line");
        var st=Array.isArray(item.start)?item.start:[0,0];
        var en=Array.isArray(item.end)?item.end:[item.width||100,0];
        ln.setAttribute("x1",String(st[0]));ln.setAttribute("y1",String(st[1]));
        ln.setAttribute("x2",String(en[0]));ln.setAttribute("y2",String(en[1]));
        ln.setAttribute("stroke",item.color||"#2b2926");
        ln.setAttribute("stroke-width",String(item.width||2));
        svg.appendChild(ln);
        box.appendChild(svg);
      }
      inner.appendChild(box);
    });

    if(activeHighlight){
      var targetEl=inner.querySelector('[data-element-id="'+activeHighlight.replace(/"/g,'\\"')+'"]');
      if(targetEl){
        var ring=el("div","cp-highlight-ring");
        ring.style.left=(targetEl.offsetLeft-4)+"px";
        ring.style.top=(targetEl.offsetTop-4)+"px";
        ring.style.width=(targetEl.offsetWidth+8)+"px";
        ring.style.height=(targetEl.offsetHeight+8)+"px";
        inner.appendChild(ring);
      }
    }

    wrap.appendChild(inner);
    function fit(){
      var s=wrap.clientWidth/vw;
      if(s>0)inner.style.transform="scale("+s+")";
    }
    stage.appendChild(wrap);
    requestAnimationFrame(fit);
    window.addEventListener("resize",fit);
  }

  function renderQuizScene(scene){
    var box=el("section","cp-quiz");
    box.appendChild(el("h2","",scene.title||"随堂小测"));
    var questions=(scene.content&&Array.isArray(scene.content.questions))?scene.content.questions:[];
    var answers={};
    var feedbacks=[];
    questions.forEach(function(q,qi){
      var qWrap=el("div","cp-quiz-q");
      qWrap.appendChild(el("strong","",(qi+1)+". "+(q.question||q.prompt||"")));
      var opts=Array.isArray(q.options)?q.options:[];
      opts.forEach(function(opt,oi){
        var label=el("label","cp-quiz-opt");
        var inp=document.createElement("input");
        inp.type="radio";inp.name="q_"+qi;inp.value=typeof opt==="string"?opt:(opt.value||opt.label||String(oi));
        inp.addEventListener("change",function(){answers[qi]=inp.value;});
        label.appendChild(inp);
        label.appendChild(el("span","",typeof opt==="string"?opt:(opt.label||opt.value||"")));
        qWrap.appendChild(label);
      });
      var fb=el("div","cp-quiz-feedback","");
      feedbacks.push({node:fb,q:q,qi:qi});
      qWrap.appendChild(fb);
      box.appendChild(qWrap);
    });
    var submit=el("button","cp-btn primary",strings.quizSubmit||"提交答案");
    submit.addEventListener("click",function(){
      feedbacks.forEach(function(item){
        var chosen=answers[item.qi];
        var expected=Array.isArray(item.q.answer)?item.q.answer[0]:item.q.answer;
        var ok=expected!==undefined&&String(chosen)===String(expected);
        item.node.className="cp-quiz-feedback"+(ok?"":" wrong");
        item.node.textContent=(ok?(strings.quizCorrect||"回答正确"):(strings.quizIncorrect||"回答有误"))+(item.q.analysis?" · "+item.q.analysis:"");
      });
    });
    box.appendChild(submit);
    stage.appendChild(box);
  }

  function renderInteractiveScene(scene){
    var frame=document.createElement("iframe");
    frame.className="cp-iframe";
    frame.title=scene.title||(strings.interactiveTitle||"互动实验");
    frame.setAttribute("sandbox","allow-scripts allow-forms");
    frame.setAttribute("referrerpolicy","no-referrer");
    if(scene.content&&typeof scene.content.html==="string"){frame.srcdoc=scene.content.html;}
    stage.appendChild(frame);
  }

  function renderRail(){
    rail.innerHTML="";
    scenes.forEach(function(s,idx){
      var b=el("button","cp-rail-btn"+(idx===sceneIdx?" active":""));
      b.appendChild(el("span","cp-rail-idx",String(idx+1).padStart(2,"0")));
      b.appendChild(el("span","cp-rail-title",s.title||("第 "+(idx+1)+" 页")));
      b.addEventListener("click",function(){stopPlayback();sceneIdx=idx;actionIdx=-1;activeSubtitle="";activeHighlight=null;render();});
      rail.appendChild(b);
    });
  }

  function updateControls(){
    btnPrev.disabled=sceneIdx<=0;
    btnNext.disabled=sceneIdx>=scenes.length-1;
    btnPlay.textContent=playing?(strings.pause||"暂停讲解"):(strings.play||"播放讲解");
    meta.textContent=(sceneIdx+1)+" / "+scenes.length;
  }

  function render(){
    body.className=railVisible?"cp-body":"cp-body cp-rail-hidden";
    renderRail();
    stage.innerHTML="";
    var scene=scenes[sceneIdx];
    if(scene.type==="slide")renderSlideScene(scene);
    else if(scene.type==="quiz")renderQuizScene(scene);
    else if(scene.type==="interactive")renderInteractiveScene(scene);
    else stage.appendChild(el("div","",strings.unsupportedScene||"Unsupported scene"));
    if(activeSubtitle)stage.appendChild(el("div","cp-subtitle",activeSubtitle));
    updateControls();
  }

  function runNextAction(){
    if(!playing)return;
    var scene=scenes[sceneIdx];
    var actions=Array.isArray(scene.actions)?scene.actions:[];
    actionIdx+=1;
    if(actionIdx>=actions.length){
      if(sceneIdx+1<scenes.length){
        sceneIdx+=1;actionIdx=-1;activeSubtitle="";activeHighlight=null;render();
        timerId=setTimeout(runNextAction,450);
      }else{stopPlayback();}
      return;
    }
    var act=actions[actionIdx];
    if(act&&(act.type==="spotlight"||act.type==="laser")&&act.elementId){
      activeHighlight=act.elementId;
      render();
      timerId=setTimeout(runNextAction,600);
      return;
    }
    if(act&&act.type==="speech"&&act.text){
      activeSubtitle=act.text;
      render();
      var audioSrc=act.audioRef?resolveMediaUrl(act.audioRef):"";
      if(audioSrc){
        var audio=new Audio(audioSrc);
        activeAudio=audio;
        audio.onended=function(){activeAudio=null;if(playing)runNextAction();};
        audio.onerror=function(){activeAudio=null;if(playing)timerId=setTimeout(runNextAction,2200);};
        audio.play().catch(function(){activeAudio=null;if(playing)timerId=setTimeout(runNextAction,2200);});
        return;
      }
      if(window.speechSynthesis){
        var u=new SpeechSynthesisUtterance(act.text);
        u.onend=function(){if(playing)runNextAction();};
        u.onerror=function(){if(playing)runNextAction();};
        window.speechSynthesis.speak(u);
        return;
      }
      timerId=setTimeout(runNextAction,Math.max(1800,Math.min(6000,act.text.length*110)));
      return;
    }
    timerId=setTimeout(runNextAction,300);
  }

  btnRail.addEventListener("click",function(){railVisible=!railVisible;render();});
  btnPrev.addEventListener("click",function(){if(sceneIdx>0){stopPlayback();sceneIdx-=1;actionIdx=-1;activeSubtitle="";activeHighlight=null;render();}});
  btnNext.addEventListener("click",function(){if(sceneIdx+1<scenes.length){stopPlayback();sceneIdx+=1;actionIdx=-1;activeSubtitle="";activeHighlight=null;render();}});
  btnPlay.addEventListener("click",function(){
    if(playing){stopPlayback();return;}
    playing=true;updateControls();runNextAction();
  });
  window.addEventListener("keydown",function(e){
    if(e.target&&/INPUT|TEXTAREA|SELECT/.test(e.target.tagName))return;
    if(e.key==="ArrowRight")btnNext.click();
    if(e.key==="ArrowLeft")btnPrev.click();
    if(e.key===" "){e.preventDefault();btnPlay.click();}
  });
  render();
})();`;
