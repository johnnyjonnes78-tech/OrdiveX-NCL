// Instance Chrome isolée. La politique du serveur n'autorise que les requêtes locales.
(async () => {
  if (location.hostname !== '127.0.0.1' || !window.failures) return;
  const passed = [];
  const check = (ok, label) => { if (!ok) throw Error(label); passed.push(label); };
  const fail = async promise => {
    try { await promise; } catch (e) { if (e.code==='STOCK_PRODUCT_CONFLICT') return; throw e; }
    throw Error('Le refus devait rester visible');
  };
  const realSync = NM.requestSync.bind(NM);
  NM._startup = () => {};
  NM.requestSync = () => {};
  NM.state = NetworkState.ONLINE;
  const rows = async () => (await DB.readSnapshot(['syncQueue'])).syncQueue;
  try {
    await DB.initDB();
    DB.AppState.currentUser = { id:1, role:'admin', name:'TEST' };
    await DB.configureSupabase('https://fictive.supabase.co', 'test');
    const ids = Array.from({length:34},(_,i)=>i+1);
    await StockSync.merge('products', ids.map(id=>({id, code:'P'+id, name:'P'+id, status:'active', updatedAt:id===1?null:100})));
    await StockLedger.commit(ids, ctx=>{
      for (const id of ids) {
        ctx.put('products',{...ctx.product(id),expiryDate:'2032-12-31'});
        ctx.receive(id, id===1?17:4, {}, {subType:'TEST'});
      }
    });
    await StockLedger.commit([1],ctx=>ctx.saveLot(ctx.lots(1)[0],{status:'blocked'}));
    await StockLedger.commit([2],ctx=>ctx.put('products',{...ctx.product(2),salePrice:12}));
    const saved = (await StockSync.pendingOperations()).map(q=>q.operation);
    const change = (i,id) => saved[i].changes.find(c=>c.table==='products' && c.row.id===id);
    check(change(0,1).base.version===null && change(0,2).base.version===100,'Version SQL nulle distincte de zéro');
    check(change(2,2).base.version===change(0,2).row.updatedAt,'Enchaînement des versions locales');
    check(saved.length===3 && !(await rows()).some(q=>q.type==='SYNC_STORE' && q.payload.store==='stock'),'Trois tickets durables sans demande redondante');
    const tx=db.transaction('syncQueue','readwrite');
    const queue=tx.objectStore('syncQueue');
    for (let i=0;i<29;i++) queue.add({id:'wake'+i,type:'SYNC_STORE',status:i===28?'processing':'error',retries:4,updatedAt:1});
    queue.add({id:'manual',type:'SYNC_STORE',status:'failed',retries:5,updatedAt:1});
    queue.add({id:'unknown',type:'other',status:'pending',retries:0,updatedAt:1});
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
    let refuse = true, calls = 0, checks = 0, sessions = 0;
    const accepted = [];
    const reply = data => ({abortSignal:async()=>({data})});
    getSupabaseClient = async () => ({
      rpc(name,{p_op:op}) {
        if (name==='ordivex_terminal_status') {
          sessions++;
          return reply({uid:'00000000-0000-4000-8000-000000000001',enforced:true,allowed:true});
        }
        calls++;
        if (refuse) return {abortSignal:async()=>({error:{message:'Document absent ou modifié (products)'}})};
        if (!accepted.length) {
          const tx=db.transaction('syncQueue','readwrite');
          tx.objectStore('syncQueue').add({id:'late',type:'SYNC_STORE',status:'pending',retries:0,updatedAt:1});
        }
        accepted.push(op);
        return reply({id:op.id,rows:op.changes.map(c=>c.row)});
      },
      from(table) {
        return {select(fields) {
          if (table!=='products' || fields!=='id,updatedAt') throw Error('Lecture superflue');
          return this;
        },in(key,list) {
          checks++;
          return reply(list.filter(id=>id!==3).map(id=>({id,updatedAt:id===1||id===2?null:id===4?101:100})));
        },upsert(){return this;},abortSignal:async()=>({error:null})};
      }
    });
    _syncInProgress=true;
    check(!await OperationQueue.process() && !calls,'Aucun envoi ni confirmation si la base est occupée');
    _syncInProgress=false;
    await Promise.all([fail(OperationQueue.process()),fail(OperationQueue.process())]);
    check(calls===1 && checks===1 && sessions===1,'29 notifications et deux appels simultanés donnent un seul envoi');
    const legacy=db.transaction('products','readwrite');
    const products=legacy.objectStore('products');
    products.add({id:81,code:'OLD81',name:'A',_synced:true,_importQty:5,_updatedAt:50});
    products.add({id:82,code:'OLD82',name:'B',_synced:true,_importQty:7,_updatedAt:51,_serverVersion:null});
    products.add({id:83,code:'OLD83',name:'C',_synced:true,_importQty:4,_updatedAt:52,updatedAt:52});
    await new Promise((resolve,reject)=>{legacy.oncomplete=resolve;legacy.onabort=()=>reject(legacy.error);});
    const report=await StockSync.inspectLocal();
    check(report.legacyImports===1 && report.stockRows===34,'Ancien import sans version signalé sans inventer de stock');
    let modal='';
    UI.modal=(_,html)=>{modal=html;};
    await showLocalStockCheck(document.createElement('button'));
    check(modal.includes('Anciennes fiches importées sans version serveur') && modal.includes('2, 3, 4'),
      'Anciennes fiches à contrôler et identifiants visibles dans les paramètres');
    const info=report.pendingDetails[0].refusal;
    check(info.checked===34 && info.unseen===1 && info.empty===1 && info.different===1 &&
      info.ids.join(',')==='2,3,4','Identification des versions et fiches invisibles');
    check(localPendingDetail(report).includes('2, 3, 4'),'Identifiants vérifiables dans le contrôle de stock');
    check(JSON.stringify(saved)===JSON.stringify((await StockSync.pendingOperations()).map(q=>q.operation)),
      'Aucune modification du contenu des trois opérations');
    await fail(OperationQueue.process());
    check(calls===1 && checks===1 && (await rows()).filter(q=>q.retries===4).length===29,
      'Pause automatique sans épuiser les tentatives des autres tables');
    refuse=false;
    const before=sessions;
    realSync(true);
    for (let i=0;i<80 && (accepted.length!==3 || NM.state==='SYNCING');i++) await new Promise(r=>setTimeout(r,100));
    check(sessions===before+1 && calls===4 && JSON.stringify(accepted)===JSON.stringify(saved),
      'Reprise manuelle unique dans le bon ordre avec le même contenu');
    const after=await rows();
    check(after.filter(q=>q.status==='done').length===29 && !after.some(q=>q.status==='stock_pending'),
      'Seules les demandes terminées et les opérations confirmées sont clôturées');
    check(after.find(q=>q.id==='late')?.status==='pending' && after.find(q=>q.id==='manual')?.status==='failed' &&
      after.find(q=>q.id==='unknown')?.status==='pending','Nouvelle saisie, échec manuel et opération inconnue conservés');
    const data=await DB.readSnapshot(['stock','lots','movements']);
    check(data.stock.reduce((v,s)=>v+s.quantity,0)===149 && data.lots.some(l=>l.status==='blocked') &&
      data.movements.length===34,'Soldes, historique et blocage du lot conservés');
  } catch (e) { failures.push(String(e.stack || e)); }
  await fetch('/results',{method:'POST',body:JSON.stringify({passed,failures})});
})();
