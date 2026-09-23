(function(){
  // sample data — replaced by router view methods when the contract ships.
  // fee split per token sums to 100 of the creator's 90% pool: cr=creator, bb=buyback, hd=holders.
  // the split is FIXED at launch (immutable) — the dashboard shows it read-only and lets you claim.
  var LAUNCHES=[
    {name:"Comet",sym:"CMET",ic:"☄️",price:"0.00042",earned:"212.9",claimable:"31.4",cr:70,bb:20,hd:10},
    {name:"Green Candle",sym:"GRN",ic:"🟢",price:"0.0247",earned:"88.1",claimable:"9.8",cr:40,bb:60,hd:0},
    {name:"Aurora Fox",sym:"FOX",ic:"🦊",price:"0.00061",earned:"17.4",claimable:"1.5",cr:100,bb:0,hd:0}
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
    return '<span class="alloc-bar" style="width:74px;height:8px;display:inline-flex;vertical-align:middle;margin-right:8px" '
      +'title="'+t.cr+'% creator · '+t.bb+'% buyback · '+t.hd+'% holders">'
      +'<span class="seg seg-c" style="width:'+t.cr+'%"></span>'
      +'<span class="seg seg-b" style="width:'+t.bb+'%"></span>'
      +'<span class="seg seg-h" style="width:'+t.hd+'%"></span></span>';
  }
  function row(t){
    var scan=t.pool?('https://dexscreener.com/near/'+t.pool):'https://dexscreener.com/near';
    return '<div class="hrow">'
      +'<div class="tk"><div class="tlogo">'+t.ic+'</div><div>'+t.name
      +'<div class="tkn-sym">$'+t.sym+' · <a class="scan" href="'+scan+'" target="_blank" rel="noopener noreferrer">chart ↗</a></div></div></div>'
      +'<div>'+t.price+' Ⓝ</div>'
      +'<div class="hide-sm">'+t.earned+' Ⓝ</div>'
      +'<div class="claimable">'+t.claimable+' Ⓝ</div>'
      +'<div>'+splitTag(t)+'<span class="split-txt mono">'+t.cr+'/'+t.bb+'/'+t.hd+' <span class="lock" title="Fixed at launch — cannot change">🔒</span></span></div>'
      +'</div>';
  }
  function render(){ holdings.innerHTML=holdings.querySelector('.head').outerHTML+LAUNCHES.map(row).join(''); }

  // claim
  document.getElementById('claimAll').addEventListener('click',function(){
    this.textContent='UI only — router.claim_creator_fees() not wired yet';
    this.disabled=true;
  });

  render();
})();
