(function(){
  var LAUNCHES=[
    {name:"Comet",sym:"CMET",ic:"☄️",price:"0.00042",chg:12.4,vol:"48.2k",claimable:"31.4",cr:70,bb:20,hd:10,spark:[4,4.3,4.1,4.8,4.6,5.4,5.1,6,5.7,6.6]},
    {name:"Green Candle",sym:"GRN",ic:"🟢",price:"0.0247",chg:-6.1,vol:"12.9k",claimable:"9.8",cr:40,bb:60,hd:0,spark:[6,6.2,5.8,5.9,5.3,5.5,5,4.8,5.1,4.7]},
    {name:"Aurora Fox",sym:"FOX",ic:"🦊",price:"0.00061",chg:3.7,vol:"5.1k",claimable:"1.5",cr:100,bb:0,hd:0,spark:[4.4,4.5,4.3,4.6,4.5,4.8,4.7,4.9,4.8,5.1]}
  ];
  var gate=document.getElementById('gate'),dash=document.getElementById('dash');
  var holdings=document.getElementById('holdings');

  function apply(){
    var on=!!(window.FLWallet&&FLWallet.get());
    gate.style.display=on?'none':'';
    dash.style.display=on?'':'none';
  }
  window.addEventListener('fl:wallet',apply); apply();

  function splitTag(t){
    return '<span class="alloc-bar" '
      +'title="'+t.cr+'% creator · '+t.bb+'% buyback · '+t.hd+'% holders">'
      +'<span class="seg seg-c" style="width:'+t.cr+'%"></span>'
      +'<span class="seg seg-b" style="width:'+t.bb+'%"></span>'
      +'<span class="seg seg-h" style="width:'+t.hd+'%"></span></span>';
  }
  function spark(t){
    var d=t.spark,n=d.length,mn=Math.min.apply(null,d),mx=Math.max.apply(null,d),rng=(mx-mn)||1;
    var W=74,H=24,pts=d.map(function(v,i){
      var x=(i/(n-1))*W, y=H-((v-mn)/rng)*(H-4)-2;
      return x.toFixed(1)+','+y.toFixed(1);
    }).join(' ');
    var col=t.chg>=0?'var(--accent)':'var(--danger)';
    return '<svg viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none" aria-hidden="true">'
      +'<polyline class="sl" points="'+pts+'" style="stroke:'+col+'"/></svg>';
  }
  function row(t){
    var scan=t.pool?('https://dexscreener.com/near/'+t.pool):'https://dexscreener.com/near';
    var up=t.chg>=0;
    return '<div class="hrow">'
      +'<div class="tk"><div class="tlogo">'+t.ic+'</div>'
        +'<div class="tkmeta">'+t.name
          +'<div class="tkn-sym">$'+t.sym+' · <a class="scan" href="'+scan+'" target="_blank" rel="noopener noreferrer">chart ↗</a></div>'
          +'<div class="hsplit">'+splitTag(t)+'<span class="split-txt mono">'+t.cr+'/'+t.bb+'/'+t.hd
            +' <span class="lock" title="Fixed at launch — cannot change">🔒</span></span></div>'
        +'</div></div>'
      +'<div>'+t.price+' <i class="nr"></i></div>'
      +'<div class="hchg '+(up?'up':'down')+'">'+(up?'+':'')+t.chg+'%</div>'
      +'<div class="hide-sm hspark">'+spark(t)+'</div>'
      +'<div class="hide-sm">'+t.vol+' <i class="nr"></i></div>'
      +'<div class="claimable">'+t.claimable+' <i class="nr"></i></div>'
      +'<div class="hact"><button class="btn btn-ghost btn-sm rowclaim" data-sym="'+t.sym+'">Claim</button></div>'
      +'</div>';
  }
  function render(){ holdings.innerHTML=holdings.querySelector('.head').outerHTML+LAUNCHES.map(row).join(''); }

  var claimAll=document.getElementById('claimAll');
  if(claimAll)claimAll.addEventListener('click',function(){
    this.textContent='UI only — router.claim_creator_fees() not wired yet';
    this.disabled=true;
  });

  holdings.addEventListener('click',function(e){
    var b=e.target.closest('.rowclaim'); if(!b)return;
    b.textContent='Not wired'; b.disabled=true;
  });

  render();
})();
