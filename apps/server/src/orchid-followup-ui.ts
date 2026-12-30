// Runs inside the existing Inbox view, using its authenticated API and thread navigation.
export const ORCHID_FOLLOWUP_UI = String.raw`
    var followBtn = $("#ibxFollow");
    function followUrl(ch) { return "/v1/inbox/" + ch + "/orchid-followups"; }
    function followChannels() {
      return S.channels.filter(function (c) {
        return ["cdf2a276-fa3d-4fe3-a46b-3ce1162a7678","657116ed-7570-4f2e-8550-a3d323618724","6bc2dc02-3d10-4737-931d-a37532bcabb2"].indexOf(c.id)>=0;
      });
    }
    function refreshFollowCount() {
      if (!followBtn.isConnected || !followChannels().length || state.me.role==="viewer") return;
      followBtn.style.display="";
      Promise.all(followChannels().map(function(c){return api(followUrl(c.id)+"?count=1");})).then(function(data){
        var total=0,waiting=0;
        data.forEach(function(x){total+=x.total;waiting+=x.waiting;});
        followBtn.textContent="Cần báo lại ("+total+")"+(waiting?" · "+waiting+" chờ lâu":"");
        followBtn.className=total?"sm":"ghost sm";
      }).catch(function(){followBtn.textContent="Cần báo lại · lỗi tải";});
    }
    function pollFollowups() {
      if (!followBtn.isConnected) return;
      if (!document.hidden) refreshFollowCount();
      setTimeout(pollFollowups,30000);
    }
    followBtn.onclick=function(){
      var dlg=modal("ibx-follow-dialog"),done=false,offset=0,seq=0;
      var channels=followChannels(),ch=channels.some(function(c){return c.id===S.ch;})?S.ch:channels[0].id;
      dlg.style.cssText="width:min(720px,95vw);max-height:88vh;overflow:auto;padding:18px;border:1px solid var(--border);border-radius:14px";
      dlg.innerHTML='<div style="display:flex;gap:6px;flex-wrap:wrap"><select aria-label="Kênh cần báo lại"></select><button class="ghost sm" data-tab>Đã xử lý</button><button class="ghost sm" data-refresh>Tải lại</button><button class="ghost sm" data-close>Đóng</button></div><p class="muted">Kiểm tra mẫu với bộ phận cắm hoa và giờ với người phụ trách giao. Chủ động trả lời trong hội thoại, rồi chọn tin đã gửi để ghi kết quả. Bảng này chỉ lưu nội bộ.</p><div data-list></div>';
      var sel=$("select",dlg),list=$("[data-list]",dlg);
      channels.forEach(function(c){
        var opt=new Option(c.name,c.id);sel.add(opt);
        api(followUrl(c.id)+"?count=1").then(function(x){opt.textContent=c.name+" ("+x.total+")";}).catch(function(){opt.textContent=c.name+" (?)";});
      });
      sel.value=ch;
      sel.onchange=function(){ch=sel.value;offset=0;load();};
      $("[data-close]",dlg).onclick=function(){dlg.closeNow();};
      $("[data-refresh]",dlg).onclick=load;
      $("[data-tab]",dlg).onclick=function(){done=!done;offset=0;this.textContent=done?"Cần báo lại":"Đã xử lý";load();};
      function date(v){return new Date(v).toLocaleString("vi-VN",{timeZone:"Asia/Ho_Chi_Minh"});}
      function button(box,title,fn){
        var b=document.createElement("button");b.className="ghost sm";b.textContent=title;b.onclick=fn;box.appendChild(b);
      }
      function row(t){
        var box=document.createElement("section");list.appendChild(box);
        box.style.cssText="padding:14px 0;border-top:1px solid var(--border);overflow-wrap:anywhere";
        var age=Math.max(0,Math.floor((Date.now()-Date.parse(t.received_at))/60000));
        var status=done?({confirmed:"Đã chốt",declined:"Không chốt",handled:"Đã báo lại"})[t.outcome]:
          !t.assigned?"Chưa ai nhận":!t.checked_at?"Đang kiểm tra":"Chờ báo khách và ghi kết quả";
        box.innerHTML='<strong>'+esc(t.customer)+' · '+esc(status)+'</strong> '+esc(t.owner||"")+
          '<div class="muted">'+date(t.received_at)+' · '+({order:"Đặt hoa",time:"Giờ giao",note:"Lời dặn"})[t.kind]+
          (!done?' · '+age+' phút':'')+'</div><p>'+esc(t.request)+'</p>'+
          (t.requested_at?'<p><b>Khách muốn giao '+date(t.requested_at)+'</b> (giờ Việt Nam)</p>':'')+
          (!done && t.photoApproval?'<p><strong>Chờ duyệt ảnh trước khi giao</strong> · Ca tiếp theo chụp hoa, gửi khách và chờ xác nhận duyệt. Lời dạ chưa phải là duyệt.</p>':'')+
          (!done && t.kind==="order"?'<p>'+esc(t.slip_status)+' '+esc(t.suggested_code||"")+' · '+esc(t.group_status)+'</p>':'')+
          (t.checked_at?'<p>Mẫu / lời dặn · '+esc(t.sample_check)+'<br>Giờ giao · '+esc(t.time_check)+'</p>':'')+
          (done?'<p>'+esc(t.final_code||t.reason||"")+' · Tin #'+esc(String(t.reply_id))+' · '+date(t.updated_at)+'</p>':'');
        if (!done && (age>=15 || (t.requested_at && Date.parse(t.requested_at)<=Date.now()))) box.style.borderLeft="4px solid #dc7400";
        var actions=document.createElement("div");actions.style.cssText="display:flex;gap:6px;flex-wrap:wrap";box.appendChild(actions);
        var channel=ch;
        function save(action,fields){
          api(followUrl(channel),{method:"POST",body:Object.assign({id:t.id,revision:t.revision,action:action},fields||{})})
            .then(function(){refreshFollowCount();load();}).catch(function(e){toast(e.message,true);});
        }
        button(actions,"Mở hội thoại",function(){
          if (S.imgs.length || S.file || ($("#ibxText") && $("#ibxText").value.trim())) {toast("Vui lòng lưu nội dung đang soạn trước.",true);return;}
          dlg.closeNow();
          var sameChannel=S.ch===channel;if(!sameChannel){$("#ibxCh").value=channel;$("#ibxCh").dispatchEvent(new Event("change"));}
          openThread((sameChannel && S.threads.find(function(x){return x.threadId===t.thread_id;})) ||
            {threadId:t.thread_id,kind:"direct",name:t.customer,avatar:"",unreadCount:0,tags:[]});
        });
        if(done)return;
        if(!t.assigned){button(actions,"Nhận việc",function(){save("claim");});return;}
        if(t.mine || isAdmin())button(actions,"Trả về hàng chờ",function(){save("release");});
        if(!t.mine)return;
        var form=document.createElement("div");form.style.cssText="display:grid;gap:7px;margin-top:10px";box.appendChild(form);
        form.innerHTML='<label>Mẫu, số cành hoặc lời dặn đã đối chiếu<input data-sample maxlength="500" style="width:100%"></label><label>Giờ giao và người xác nhận / phương án thay thế<input data-time maxlength="500" style="width:100%"></label><label><input type="checkbox" data-ok> Đã xác minh làm được mẫu và đáp ứng giờ đã thống nhất</label>';
        $("[data-sample]",form).value=t.sample_check||"";$("[data-time]",form).value=t.time_check||"";$("[data-ok]",form).checked=t.feasible;
        button(form,"Lưu kiểm tra trước khi báo lại",function(){save("check",{sample:$("[data-sample]",form).value,time:$("[data-time]",form).value,feasible:$("[data-ok]",form).checked});});
        if(!t.checked_at)return;
        var replies=document.createElement("select");replies.add(new Option("Chọn tin đã báo kết quả sau khi kiểm tra",""));
        (t.replies||[]).forEach(function(x){replies.add(new Option(date(x.sent_at)+" · "+x.text,x.id));});form.appendChild(replies);
        if(t.kind==="order"){
          var code=document.createElement("input");code.placeholder="Mã phiếu KiotViet";code.value=t.verified_code||t.suggested_code||"";form.appendChild(code);
          var hint=document.createElement("small");form.appendChild(hint);
          code.oninput=function(){hint.textContent="Nếu phải bàn giao thủ công, kèm mã này trong tin phân đơn đúng nhóm Phan Don Cam Hoa [BG "+t.id+" "+(code.value.trim()||"MÃ_PHIẾU")+"]";};code.oninput();
          if(t.feasible)button(form,"Đối chiếu phiếu và báo nhóm trước khi báo khách",function(){save("verify",{code:code.value});});
          if(t.verified_at){
            var proof=document.createElement("strong");proof.textContent="Đã đối chiếu "+t.verified_code+" lúc "+date(t.verified_at)+". Hãy báo khách trong hội thoại và chọn tin gửi sau mốc này.";form.appendChild(proof);
            button(form,"Ghi đã chốt và báo khách",function(){save("confirmed",{reply:replies.value,code:code.value});});
          }
          var why=document.createElement("input");why.placeholder="Lý do nếu không chốt";form.appendChild(why);
          button(form,"Đã báo khách · không chốt",function(){save("declined",{reply:replies.value,reason:why.value});});
        }else button(form,"Đã báo lại khách",function(){save("handled",{reply:replies.value});});
      }
      function load(){
        var n=++seq;list.textContent="Đang tải…";
        api(followUrl(ch)+"?done="+(done?"1":"0")+"&offset="+offset).then(function(data){
          if(n!==seq)return;
          list.textContent=data.rows.length?"":"Không có việc trong trang này.";
          data.rows.forEach(row);
          if(offset)button(list,"Trang trước",function(){offset-=40;load();});
          if(offset+40<data.total)button(list,"Trang sau",function(){offset+=40;load();});
        }).catch(function(e){if(n===seq)list.textContent=e.message;});
      }
      dlg.showModal();load();
    };
`;
