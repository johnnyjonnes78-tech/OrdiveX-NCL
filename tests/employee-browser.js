// Origine et profil jetables. Supabase est simulé sans envoi sur le réseau.
(async()=>{
  const passed=[];
  const check=(ok,label)=>{if(!ok)throw Error(label);passed.push(label);};
  const field=id=>document.getElementById(id);
  try {
    await DB.initDB();
    const scope='https://abcdefghijklmnopqrst.supabase.co';
    const link=document.createElement('textarea');
    link.id='restore-magic-link';
    link.value='https://example.org/?sb_url='+encodeURIComponent(scope)+'&sb_key=test-publishable';
    document.body.appendChild(link);
    let setup=false, approved=false, denied=false, pulls=0, pushes=0, requests=0, loggedOut=0;
    const user={id:83,name:'Employé',username:'agent',role:'caissier',active:true,updatedAt:100};
    const sb={supabaseUrl:scope,rpc(name,params){return {abortSignal:async()=>{
      if(name==='ordivex_terminal_status') return {data:{
        uid:'session-test',allowed:approved,enforced:true,registered:false,
        employeeLogin:true,employeeId:approved?user.id:null}};
      if(name==='ordivex_employee_logout'){loggedOut++;approved=false;return {data:true};}
      if(name!=='ordivex_employee_login') throw Error('appel inattendu');
      requests++;
      if (denied || params.p_username!==(setup?'nouveau':'agent')||params.p_password!=='pass-test')
        return {data:{status:'denied'}};
      if(setup) {
        approved=true;
        return {data:{status:'ok',account:{...user,id:85,username:'nouveau'},loginId:'initial',pinVerified:false}};
      }
      if(!params.p_pin)return {data:{status:'pin_required'}};
      if(params.p_pin!=='6382')return {data:{status:'denied'}};
      approved=true;
      return {data:{status:'ok',account:user,loginId:'test-login',pinVerified:true,permissions:'{"pos_discount":false}'}};
    }};}};
    getSupabaseClient=async()=>navigator.onLine?sb:null;
    const network=state=>Object.defineProperty(navigator,'onLine',{configurable:true,value:state});
    NM.requestPull=()=>{pulls++;};
    NM.requestSync=()=>{pushes++;};
    let page;
    Router.navigate=next=>{page=next;};
    Onboarding.container=field('app-content');
    await Onboarding.handleRestore();
    check(page==='login' && !requests && !pulls,'Lien de configuration puis connexion avant récupération');
    window.initSidebar=()=>{};
    window.updateTopbar=()=>{};
    _showLoginSuccessSplash=()=>{};
    renderLogin(field('app-content'));
    field('login-username').value='Agent';
    field('login-password').value='pass-test';
    const submit=()=>handleLogin({preventDefault(){}});
    const waitFor=async predicate=>{
      for(let i=0;i<150&&!predicate();i++)await new Promise(r=>setTimeout(r,15));
      if(!predicate())throw Error('Délai dépassé sur le clavier PIN');
    };
    const press=digits=>{for(const n of digits)document.querySelector('#pin-gate-numpad [data-n="'+n+'"]').click();};
    const type=key=>document.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    const first=submit();
    await waitFor(()=>field('pin-gate-overlay'));
    check(!field('login-pin')&&document.querySelectorAll('.pin-dot').length===4&&!DB.AppState.currentUser&&!approved,'Ancien clavier PIN et quatre points');
    check((await DB.dbGetAll('users')).length===0,'Aucun compte importé avant validation');
    press('12'); type('Backspace');
    check(document.querySelectorAll('.pin-dot.filled').length===1,'Retour arrière du clavier');
    type('Escape');
    field('pin-gate-logout').click();
    await first;
    check(!DB.AppState.currentUser&&!field('pin-gate-overlay')&&!field('login-password').value,'Changer d’utilisateur sans session');
    field('login-password').value='pass-test';
    const login=submit();
    await waitFor(()=>field('pin-gate-overlay'));
    press('6399');
    await waitFor(()=>field('pin-gate-error')?.textContent.includes('incorrect'));
    check(!DB.AppState.currentUser&&!approved,'Refus du PIN invalide');
    const attempts=requests;
    for(const n of '63826382')type(n);
    await login;
    check(requests===attempts+1 && !field('pin-gate-overlay'),'Une validation du PIN malgré les frappes répétées');
    check(DB.AppState.currentUser?.id===83&&approved,'Connexion sans inscription du poste');
    check(pulls>0&&pushes>0,'Déclenchement automatique de la synchronisation');
    check(DB.AppState.currentUser.permissions.pos_discount===false,'Permissions individuelles disponibles dès la connexion');
    check((await DB.dbGetAll('users')).length===1,'Récupération du seul compte employé');
    await _checkSyncAccess(sb);
    approved=false;
    // _checkSyncAccess est désactivé depuis le 20/12/2026 (demande explicite :
    // aucun appareil légitime ne doit jamais être bloqué) — une révocation
    // côté registre ne doit plus jamais interrompre la synchro locale.
    let blocked=false;
    try {await _checkSyncAccess(sb);} catch{blocked=true;}
    check(!blocked,'Pas de suspension après révocation (contrôle de poste désactivé)');
    await Auth.logout();
    check(loggedOut===1&&!DB.AppState.currentUser,'Déconnexion serveur et locale');
    denied=true;
    check(!await Auth.login('agent','pass-test','6382'),'Un refus explicite prime sur la copie locale');
    const before=requests;
    network(false);
    const offline=submit();
    await waitFor(()=>field('pin-gate-overlay'));
    check(DB.AppState.currentUser?.id===83,'Connexion hors ligne préservée');
    check(requests===before,'Aucun envoi de mot de passe hors ligne');
    denied=false;
    network(true);
    let early=false;
    try {await _checkSyncAccess(sb);}catch{early=true;}
    check(!early && requests===before,'Pas de blocage même avant saisie du PIN local (contrôle de poste désactivé)');
    press('6382');
    await offline;
    check(!field('pin-gate-overlay'),'Même clavier PIN hors ligne');
    await Promise.all([_checkSyncAccess(sb),_checkSyncAccess(sb)]);
    check(requests===before+1 && approved,'Une seule vérification du compte au retour du réseau');
    await Auth.logout();
    network(true);
    sb.supabaseUrl='https://other.supabase.co';
    check(!await Auth.login('agent','pass-test')&&requests===before+1,'Projet modifié refusé avant envoi');
    sb.supabaseUrl=scope;
    setup=true;
    field('login-username').value='nouveau';
    UI.modal=(title,html)=>{
      const element=document.createElement('div');
      element.innerHTML=html;
      document.body.appendChild(element);
      return element;
    };
    const initial=pushes;
    await submit();
    check(field('save-pin-btn')&&initial===pushes,'Création du premier PIN avant le démarrage de la synchronisation');
    await new Promise(resolve=>setTimeout(resolve,400));
    [1,2,3,4].forEach(i=>{field('new-pin-'+i).value=String(i+2);});
    field('save-pin-btn').click();
    for(let i=0;i<50 && pushes===initial;i++)await new Promise(resolve=>setTimeout(resolve,20));
    check(pushes>initial&&(await DB.dbGetByKey('settings','pin_user_85')).value==='3456','Démarrage après choix du premier PIN');
    await Auth.logout();
  }catch(error){failures.push(error.stack||error.message);}
  await fetch('/results',{method:'POST',body:JSON.stringify({passed,failures})});
})();
