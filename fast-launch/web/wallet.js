/* FastLaunch shared wallet/login modal — UI shell.
   Login methods: external NEAR wallets (via near-wallet-selector, wired later) +
   social login (Google / X) that DETERMINISTICALLY restores the SAME NEAR account
   via a non-custodial MPC service — never a fresh keypair. Demo state only for now. */
(function(){
  var KEY='fl_demo_acct';
  var METHODS={
    meteor:{ic:'☄️',nm:'Meteor Wallet',dsc:'browser extension'},
    hot:{ic:'🔥',nm:'HOT Wallet',dsc:'telegram · mobile'},
    mnw:{ic:'🌐',nm:'MyNEAR Wallet',dsc:'web wallet'},
    nightly:{ic:'🌙',nm:'Nightly',dsc:'extension · mobile'},
    google:{ic:'G',nm:'Continue with Google',dsc:'auto-restores your NEAR account'},
    x:{ic:'𝕏',nm:'Continue with X',dsc:'auto-restores your NEAR account'},
    import:{ic:'⇩',nm:'Import wallet',dsc:'paste an existing key / seed'}
  };
  var modal;
  function build(){
    modal=document.createElement('div'); modal.className='modal-bg';
    modal.innerHTML=''
    +'<div class="modal" role="dialog" aria-modal="true">'
    +'<div class="modal-head"><h3>Connect to FastLaunch</h3><button class="x" data-close>×</button></div>'
    +'<p class="cap">One account for launching, trading and claiming fees.</p>'
    +'<div class="wsec">NEAR wallets</div>'
    +opt('meteor')+opt('hot')+opt('mnw')+opt('nightly')
    +'<div class="wdiv">or sign in — we create &amp; restore your NEAR account</div>'
    +opt('google')+opt('x')
    +'<div class="wdiv">advanced</div>'+opt('import')
    +'<div class="wsafe">Social login derives the same NEAR account every time via a non-custodial MPC network — your keys are never stored by us and never regenerated. Export anytime.</div>'
    +'</div>';
    document.body.appendChild(modal);
    modal.addEventListener('click',function(e){
      if(e.target===modal||e.target.hasAttribute('data-close'))return close();
      var o=e.target.closest('[data-m]'); if(o)pick(o.getAttribute('data-m'));
    });
    document.addEventListener('keydown',function(e){if(e.key==='Escape')close()});
  }
  function opt(k){var m=METHODS[k];
    return '<button class="wopt" data-m="'+k+'"><span class="ic">'+m.ic+'</span>'
      +'<span><span class="nm">'+m.nm+'</span><br><span class="dsc">'+m.dsc+'</span></span>'
      +'<span class="go">→</span></button>';
  }
  function open(){ if(!modal)build(); modal.classList.add('on'); }
  function close(){ if(modal)modal.classList.remove('on'); }

  function pick(k){
    // DEMO: real build hands off to wallet-selector (external) or the MPC social
    // provider (google/x), both of which return a persistent account id.
    var acct = (k==='google'||k==='x') ? 'you.near' : 'demo.near';
    localStorage.setItem(KEY, JSON.stringify({acct:acct,via:k}));
    close(); apply();
  }
  function disconnect(){ localStorage.removeItem(KEY); apply(); }
  function state(){ try{return JSON.parse(localStorage.getItem(KEY))}catch(e){return null} }

  function apply(){
    var s=state();
    // connect buttons -> account chip (or back to button)
    document.querySelectorAll('[data-connect]').forEach(function(el){
      if(s){
        el.outerHTML='<span class="acct" data-connect><span class="dot"></span>'+s.acct
          +'<button class="out" data-disconnect title="Disconnect">⏻</button></span>';
      }
    });
    if(!s){
      document.querySelectorAll('.acct[data-connect]').forEach(function(el){
        el.outerHTML='<button class="btn btn-ghost" data-connect>Connect wallet</button>';
      });
    }
    // notify pages
    window.dispatchEvent(new CustomEvent('fl:wallet',{detail:s}));
  }

  document.addEventListener('click',function(e){
    if(e.target.closest('[data-disconnect]')){e.preventDefault();return disconnect();}
    if(e.target.closest('[data-connect]')){e.preventDefault();return open();}
  });

  window.FLWallet={open:open,disconnect:disconnect,get:state};
  if(document.readyState!=='loading')apply(); else document.addEventListener('DOMContentLoaded',apply);
})();
