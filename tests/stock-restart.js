// Données exclusivement synthétiques servies sur une origine éphémère.
(async () => {
  const role = location.pathname.slice(1);
  const headers = {'x-qa-poste':role, 'x-qa-token':location.hash.slice(1)};
  const call = async (path, body = {}) => (await fetch(path, {method:'POST',headers,body:JSON.stringify({role,...body})})).json();
  const check = (condition, label) => { if (!condition) throw Error(label); };
  const row = async id => (await DB.dbGetAll('stock','productId',id))[0];
  const lotSum = async id => (await DB.dbGetAll('lots','productId',id)).reduce((n,l)=>n+l.quantity,0);
  const receipt = n => StockLedger.commit([102],ctx=>ctx.receive(102,n,{},{subType:'PURCHASE'}));
  const snapshot = async () => {
    const data = await call('/snapshot');
    for (const table of ['products','stock','lots','movements']) await StockSync.merge(table,data[table]);
  };
  function setOnline(state) {
    Object.defineProperty(navigator,'onLine',{ configurable:true, value:state });
    dispatchEvent(new Event(state?'online':'offline'));
  }
  function clear(names) {
    return new Promise((resolve,reject) => {
      const tx=db.transaction(names,'readwrite');
      for (const name of names) tx.objectStore(name).clear();
      tx.oncomplete=resolve;
      tx.onabort=()=>reject(tx.error);
    });
  }
  try {
    await DB.initDB();
    const client=supabase.createClient(location.origin,'test',{
      global:{headers},
      auth:{persistSession:false, autoRefreshToken:false, detectSessionInUrl:false}
    });
    const sb = {
      from(name) {
        if (name === 'app_users') {
          const query=client.from(name);
          return {select:(...args)=>query.select(...args),upsert(){return this;},abortSignal:async()=>({error:null})};
        }
        return { upsert(){return this;}, abortSignal:async()=>({error:null}) };
      },
      rpc: (...args)=>client.rpc(...args)
    };
    getSupabaseClient = async () => navigator.onLine ? sb : null;
    if (!location.search) {
      DB.AppState.currentUser={id:role==='A'?1:2,role:'admin',name:'demo'};
      await DB.dbPut('settings',{key:'pharmacy_name',value:'TEST'});
      await DB.configureSupabase(location.origin,'test');
      await DB.dbPut('users',{id:1,username:'test',password:'pass-test',active:true,role:'admin',name:'Test'});
      await DB.dbPut('users',{id:2,username:'off',password:'test',active:false,role:'admin'});
      await snapshot();
      const qty=role==='A'?3:4;
      const sale={id:role==='A'?601:602,status:'completed',date:new Date().toISOString(),itemCount:1,total:qty*10};
      await commitSaleStock(sale,[{productId:101,name:'DEMO',qty,saleMode:'box',total:qty*10,unitPrice:10}]);
      await call('/barrier');
      await DB._internalSyncToSupabase();
      await call('/barrier');
      await snapshot();
      const stock=await row(101);
      check(stock.quantity===3 && !stock._stockConflict && await lotSum(101)===3,'solde concurrent '+JSON.stringify(stock));
      check((await DB.dbGet('sales',sale.id))._synced,'ticket');
      if (role==='B') {
        const stamp=Date.now()+1000;
        await StockSync.merge('stock',[{id:203,productId:103,quantity:0,updatedAt:stamp,lastMovementId:9001}]);
        await StockSync.merge('movements',[{id:9001,productId:103,quantity:-1,stockAfter:0,date:new Date(stamp).toISOString(),updatedAt:stamp}]);
        check((await row(103)).quantity===20 && (await row(103))._stockConflict==='waiting','zéro injustifié');
        await call('/result',{result:{role,stock:3,unexplainedZero:'bloqué'}});
        return;
      }
      await receipt(5);
      let failed=false;
      try { await DB._internalSyncToSupabase(); } catch (_) { failed=true; }
      check(failed && !(await row(102))._synced,'perte de réponse non détectée '+JSON.stringify([failed,await row(102)]));
      setOnline(false);
      await receipt(2);
      check((await StockSync.pendingOperations()).length===2,'file hors ligne');
      await DB.autoBackupToStorage();
      await call('/kill');
      return;
    }

    setOnline(false);
    check(!await Auth.login('off','test') && Auth.lastLoginError==='inactive','compte désactivé');
    check(!await Auth.login('test','incorrect'),'mot de passe');
    check(await Auth.login('test','pass-test'),'connexion hors ligne après arrêt');
    DB.AppState.currentUser=null;
    await clear(['users']);
    check(await Auth.login('test','pass-test'),'secours hors ligne sans session préalable');
    check((await row(102)).quantity===17 && (await StockSync.pendingOperations()).length===2,'durabilité de deux réceptions');
    const backup = await DB.autoBackupToStorage();
    check(backup.data.syncQueue.filter(q=>q.status==='stock_pending').length===2,'sauvegarde des opérations');
    await clear(['stock','products','lots','movements','syncQueue']);
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = () => {};
    try { await DB.restoreFromBackup(JSON.parse(JSON.stringify(backup))); }
    finally { HTMLAnchorElement.prototype.click = click; }
    check((await row(102)).quantity===17 && (await StockSync.pendingOperations()).length===2,'restauration');
    setOnline(true);
    await DB._internalSyncToSupabase();
    await DB._internalSyncToSupabase();
    await snapshot();
    const result = await row(102);
    check(result._synced && !result._stockConflict && result.quantity===17 && await lotSum(102)===17,'reprise');
    check(!(await StockSync.pendingOperations()).length,'file non vide');
    DB.AppState.currentUser=null;
    check(await Auth.login('autre','test3'),'récupération ciblée après reconnexion');
    check((await DB.readSnapshot(['users'])).users.length===3,'les comptes existants sont préservés');
    await call('/result',{result:{role,stock:3,restart:true,offlineLogin:true,missingUser:true,restore:true,receipts:17}});
  } catch (error) { await call('/result',{result:{role,error:String(error.stack||error)}}); }
})();
