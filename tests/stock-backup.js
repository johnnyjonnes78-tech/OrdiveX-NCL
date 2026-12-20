// Tests de restauration uniquement dans le profil jetable de stock-browser.cjs.
(async()=>{
  if (location.hostname !== '127.0.0.1' || !window.failures) return;
  const passed = [];
  const check = (ok,label) => (ok ? passed : failures).push(label);
  const clone = value => JSON.parse(JSON.stringify(value));
  const tables = ['sales','saleItems','products','stock','lots','movements','syncQueue'];
  const snapshot = async () => JSON.stringify(await DB.readSnapshot(tables));
  const attempt = async (backup,label) => {
    const before = await snapshot();
    let blocked = false;
    try { await DB.restoreFromBackup(backup); } catch { blocked = true; }
    check(blocked && before===await snapshot(),label);
  };
  try {
    HTMLAnchorElement.prototype.click = () => {};
    const database = await DB.initDB();
    DB.AppState.currentUser = {id:1,role:'admin',name:'TEST'};
    const pid = await DB.dbAdd('products',{name:'TEST',code:'QA',status:'active',salePrice:10});
    const receive = amount => StockLedger.commit([pid],ctx=>ctx.receive(pid,amount,{}, {subType:'PURCHASE'}));
    await receive(12);
    const ticket = {id:StockLedger.id(),status:'completed',date:new Date().toISOString(),itemCount:1,total:20};
    await commitSaleStock(ticket,[{productId:pid,name:'TEST',saleMode:'box',qty:2,unitPrice:10,total:20}]);
    let blob;
    const create = URL.createObjectURL;
    try {
      URL.createObjectURL = file=>{ blob=file; return create.call(URL,file); };
      await window.doBackup();
    } finally { URL.createObjectURL=create; }
    const manual = JSON.parse(await blob.text());
    check(manual.checksum && manual.data?.syncQueue?.length===3 && Array.isArray(manual.data.invoices),
      'Le bouton des paramètres exporte l’empreinte, la file et les factures');
    const source = manual;
    check(source.data.stock[0].quantity===10 && source.data.saleItems.length===1,'Vente témoin sur 12, reste 10');
    const legacy = () => ({data:clone(source.data)});
    let copy = legacy();
    copy.data.sales=[];
    await attempt(copy,'Ticket absent avec débit conservé');
    copy = legacy();
    copy.data.saleItems=[];
    await attempt(copy,'Ligne de vente absente avec débit conservé');
    copy = legacy();
    const duplicate = clone(copy.data.syncQueue[0]);
    duplicate.operation.id = 'b'.repeat(32);
    copy.data.syncQueue.unshift(duplicate);
    await attempt(copy,'Deux opérations sous la même clé de file');
    copy = legacy();
    for (const row of [copy.data.stock[0],copy.data.lots[0]]) {
      row.quantity=0;
      row._updatedAt+=10000;
    }
    await attempt(copy,'Solde plus récent à zéro sans mouvement de sortie');
    const clear = async () => new Promise((resolve,reject)=>{
      const tx = database.transaction(tables,'readwrite');
      for (const table of tables) tx.objectStore(table).clear();
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    await clear();
    await DB.restoreFromBackup(clone(source));
    const restored = await DB.readSnapshot(tables);
    check(restored.stock[0].quantity===10 && restored.sales.length===1 && restored.saleItems.length===1 &&
      restored.syncQueue.length===source.data.syncQueue.length,'Reprise des tickets et de la file sur une caisse vide');
    await clear();
    copy = clone(source);
    copy.data.movements.pop();
    await attempt(copy,'Mouvement en attente absent sur une caisse vide');
    await clear();
    copy = clone(source);
    copy.data.products[0].name='Modifié';
    await attempt(copy,'Fichier modifié après export sur une caisse vide');
    await clear();
    const settled = legacy();
    settled.data.syncQueue = [];
    for (const table of tables) for (const row of settled.data[table]) {
      delete row._stockOp;
      row._synced = true;
    }
    await DB.restoreFromBackup(clone(settled));
    copy = clone(settled);
    copy.data.sales = [];
    await attempt(copy,'Ticket synchronisé absent d’une copie historique');
    copy = clone(settled);
    for (const row of [copy.data.stock[0],copy.data.lots[0]]) {
      row.quantity = 0;
      row._updatedAt += 10000;
    }
    await attempt(copy,'Ancienne copie sans empreinte, baisse sans mouvement refusée');
    await StockLedger.commit([pid],ctx=>ctx.withdraw(pid,4,ctx.lots(pid),{subType:'SALE'}));
    const updated = clone(await DB.autoBackupToStorage());
    await clear();
    await DB.restoreFromBackup(clone(settled));
    await DB.restoreFromBackup(updated);
    const after = await DB.readSnapshot(tables);
    check(after.stock[0].quantity===6 && after.lots[0].quantity===6 &&
      after.movements.length===3,'Baisse de 10 à 6 justifiée par un mouvement et un lot');
    const daily = JSON.parse(localStorage.getItem('pharma_auto_backup_'+updated.exportedAt.slice(0,10)));
    const durable = await localSnapshot('latest/');
    check(daily.checksum===updated.checksum && durable.checksum===updated.checksum && durable.data.stock[0].quantity===6,
      'La restauration conserve la dernière sauvegarde automatique et la copie du jour');
    const setItem=Storage.prototype.setItem;
    try {
      Storage.prototype.setItem=()=>{ throw new DOMException('Quota atteint','QuotaExceededError'); };
      const backup=await DB.autoBackupToStorage();
      const latest=await localSnapshot('latest/');
      check(latest.exportedAt===backup.exportedAt && latest.checksum===await backupFingerprint(latest.data),
        'Sauvegarde durable de petite taille même avec un localStorage saturé');
    } finally { Storage.prototype.setItem=setItem; }
    const beforeCheck = await snapshot();
    const report = await StockSync.inspectLocal();
    check(report.pending===1 && !report.noOperation && !report.mismatch && !report.invalidHead &&
      !report.invalidHistory && !report.unlinked && !report.conflicts,
      'Diagnostic hors ligne cohérent après restauration de la sortie');
    let content = '';
    UI.modal = (_,html)=>{ content = html; };
    const button=document.createElement('button');
    button.textContent='Contrôler';
    await showLocalStockCheck(button);
    check(!button.disabled && content.includes('Opérations en attente') && content.includes('Conservez la copie') &&
      beforeCheck===await snapshot(),'Contrôle de la caisse en lecture seule depuis les paramètres');
    // Simuler une ancienne file avec plus d'une page ainsi qu'un solde
    // orphelin, une opération mal orientée et un mouvement de tête absent.
    await new Promise((resolve,reject)=>{
      const tx=database.transaction(['syncQueue','stock','movements'],'readwrite');
      const queue=tx.objectStore('syncQueue');
      for(let i=0;i<105;i++) queue.add({id:'qa-'+i,status:'stock_pending',project:i?'':'https://other.example',operation:{id:'op-'+i}});
      queue.add({id:'qa-del',type:'delete',status:'pending',storeName:'products'});
      tx.objectStore('stock').add({id:121,productId:333,quantity:23,lastMovementId:309,_synced:false});
      tx.objectStore('movements').add({id:308,productId:333,quantity:1,stockBefore:0,stockAfter:23,_synced:true});
      tx.oncomplete=resolve;
      tx.onabort=()=>reject(tx.error);
    });
    const issue = await StockSync.inspectLocal();
    check(issue.pending===106 && issue.pendingDeletes===1 && issue.wrongProject===1 &&
      issue.unlinked===1 && issue.unlinkedUnits===23 && issue.unlinkedMovements===1 && issue.noOperation===1 &&
      issue.invalidHistory===1 && issue.invalidHead===1,
      'Contrôle de toute la file, des références perdues et des mouvements contradictoires');
    // Exemple synthétique. Les 138 lignes de cet essai concernent un seul
    // produit. Le détail du poste de l'utilisateur dépend de sa copie locale.
    await clear();
    await new Promise((resolve,reject)=>{
      const tx=database.transaction(tables,'readwrite');
      tx.objectStore('products').add({id:22,code:'P22',name:'TEST',_synced:false});
      tx.objectStore('stock').add({id:33,productId:22,quantity:135,lastMovementId:135,_synced:false});
      tx.objectStore('lots').add({id:44,productId:22,quantity:135,status:'active',_synced:false});
      for(let i=1;i<=135;i++) tx.objectStore('movements').add({
        id:i,productId:22,quantity:1,stockBefore:i-1,stockAfter:i,previousMovementId:i>1?i-1:null,
        _synced:false,_stockOp:i>133?'operation-absente':null
      });
      tx.oncomplete=resolve;
      tx.onabort=()=>reject(tx.error);
    });
    const snapshot138 = await snapshot();
    const counts = await StockSync.inspectLocal();
    const breakdown = counts.noOperationByStore;
    check(counts.pending===0 && counts.noOperation===138 && counts.affectedProductIds===1 &&
      !counts.missingProductId && ['wrongProject','pendingDeletes','conflicts','mismatch','missingLots',
        'unlinked','unlinkedUnits','unlinkedMovements','invalidHead','invalidHistory'].every(k=>counts[k]===0),
      'File vide et 138 lignes à contrôler sans écart de quantité sur le produit témoin');
    check(breakdown.products.unconfirmed===1 && breakdown.stock.unconfirmed===1 && breakdown.lots.unconfirmed===1 &&
      breakdown.movements.unconfirmed===133 && breakdown.movements.missingOperation===2,
      'Distinction par table entre absence de numéro et opération introuvable');
    await showLocalStockCheck(button);
    const modal=document.createElement('div');
    modal.innerHTML=content;
    const total=[...modal.querySelectorAll('details[open] tbody tr:last-child > *')].map(n=>n.textContent.trim());
    check(modal.querySelectorAll('details').length===12 && total.join('|')==='Total|136|2|138' &&
      modal.textContent.includes('distincts dans ces lignes 1') && snapshot138===await snapshot(),
      'Douze explications et détail des 138 lignes affichés sans modifier la caisse');

    // Reproduire les compteurs d'une caisse ancienne, sans déduire la nature
    // de son opération réelle. Ici, une vente touche deux produits.
    await clear();
    await new Promise((resolve,reject)=>{
      const tx=database.transaction(tables,'readwrite');
      const add=(name,row)=>tx.objectStore(name).add({...row,_synced:false,_updatedAt:1000});
      for(let id=1;id<=35;id++) {
        add('products',{id,code:'QA'+id,name:'TEST',status:'active',salePrice:10});
        if(id>33) continue;
        add('stock',{id,productId:id,quantity:10,lastMovementId:id<=4?33+id:id});
        add('lots',{id,productId:id,quantity:10,status:'active',location:'rayon'});
        const first=id<=4?9:10;
        add('movements',{id,productId:id,quantity:first,stockAfter:first});
        if(first===9) add('movements',{id:33+id,productId:id,quantity:1,stockAfter:10});
      }
      tx.oncomplete=resolve;
      tx.onabort=()=>reject(tx.error);
    });
    const baseline=await StockSync.inspectLocal();
    check(baseline.noOperation===138 && !baseline.pending && baseline.withoutBefore===37,
      '35 fiches, 33 soldes, 33 lots et 37 mouvements anciens sans opération');
    const target='https://qa.supabase.co';
    const denied=async work=>{try {await work();return false;} catch {return true;}};
    check(await denied(()=>DB.configureSupabase(target,'test')) &&
      !(await DB.dbGetByKey('settings','supabase_url')),'Pas de rattachement implicite des anciennes lignes, même avec une file vide');
    const unassigned=clone((await DB.autoBackupToStorage()).data);
    unassigned.settings.push({key:'supabase_url',value:target},{key:'supabase_key',value:'test'});
    await attempt({data:unassigned},'Restauration sur une caisse locale non vide avec un projet ajouté après coup refusée');
    await commitSaleStock({...ticket,id:StockLedger.id(),itemCount:2},
      [1,2].map(productId=>({productId,name:'TEST',saleMode:'box',qty:1,unitPrice:10,total:10})),
      'PRIVE_TEST');
    const before134=await snapshot();
    const result=await StockSync.inspectLocal();
    const tabs=['products','stock','lots','movements'];
    check(result.noOperation===134 && result.affectedProductIds===35 &&
      tabs.map(t=>result.noOperationByStore[t].unconfirmed).join('/')==='35/31/31/37' &&
      tabs.every(t=>result.noOperationByStore[t].missingOperation===0) &&
      tabs.map(t=>result.pendingRows[t]).join('/')==='0/2/2/2',
      '138 à 134 lignes sans numéro, quatre lignes reprises dans la file et deux nouveaux mouvements');
    const byTable=JSON.parse(before134);
    check(result.products===35 && result.stockRows===33 && result.lotRows===33 && result.movements===39 &&
      result.pending===1 && result.pendingWithoutProject===1 && result.withoutBefore===37 &&
      ['wrongProject','pendingDeletes','conflicts','mismatch','missingLots','unlinked','unlinkedUnits',
        'unlinkedMovements','invalidHead','invalidHistory','withoutHead'].every(k=>result[k]===0) &&
      ['stock','lots'].every(t=>byTable[t].every(r=>r.quantity===(r.productId<=2?9:10))) &&
      byTable.sales.length===1 && byTable.saleItems.length===2,
      '328 unités sur 330 après la vente de deux unités, aucune autre variation');
    await showLocalStockCheck(button);
    modal.innerHTML=content;
    check(modal.textContent.includes('Aucun projet Supabase') && modal.textContent.includes('Vente') &&
      modal.textContent.includes('2 produit(s)') && modal.textContent.includes('2 mouvements sur 39') &&
      !content.includes('PRIVE_TEST') && !JSON.stringify(result).includes('PRIVE_TEST') &&
      before134===await snapshot(),'Détail de la file et couverture du calcul sans nom de patient ni écriture');
    let rpcCalls=0;
    const client={rpc(){rpcCalls++;throw new Error('Envoi interdit');}};
    check(await denied(()=>StockSync.flush(client)) && !rpcCalls && before134===await snapshot(),
      'Opération sans projet conservée sans appel au serveur');
    const copy134=await DB.autoBackupToStorage();
    await clear();
    await DB.restoreFromBackup(clone(copy134));
    const recovered=await StockSync.inspectLocal();
    check(recovered.pending===1 && recovered.noOperation===134 && recovered.movements===39 &&
      recovered.pendingDetails[0].products===2 && (await DB.dbGetAll('sales')).length===1,
      'Restauration des 134 lignes et de la vente en attente sans double écriture');
    const wrong=clone(copy134.data);
    wrong.settings.push({key:'supabase_url',value:target});
    await attempt({data:wrong},'Restauration refusée si le fichier rattache une opération locale à un projet');
    wrong.syncQueue.find(op=>op.status==='stock_pending').project=target;
    await attempt({data:wrong},'Même opération réaffectée dans la copie, caisse et file préservées');
    // Simuler un ancien client qui avait déjà associé un projet après coup.
    await new Promise((resolve,reject)=>{
      const tx=database.transaction('settings','readwrite');
      tx.objectStore('settings').put({key:'supabase_url',value:target});
      tx.objectStore('settings').put({key:'supabase_key',value:'test'});
      tx.oncomplete=resolve;
      tx.onabort=()=>reject(tx.error);
    });
    const afterConfig=await snapshot();
    check(await denied(()=>StockSync.flush(client)) && !rpcCalls && afterConfig===await snapshot(),
      'Projet ajouté après la vente, aucun envoi de l’opération locale');
    check(await denied(()=>DB.configureSupabase('https://other.example','other')) &&
      await denied(()=>DB.dbPut('settings',{key:'supabase_url',value:'https://other.example'})) &&
      (await DB.dbGetByKey('settings','supabase_key')).value==='test',
      'Un changement de pharmacie ne remplace ni le projet ni sa clé');
    await DB.configureSupabase(target+'/','rotation');
    const configured=await StockSync.inspectLocal();
    check(configured.configuration==='configured' && configured.pendingWithoutProject===1 &&
      (await DB.dbGetByKey('settings','supabase_key')).value==='rotation' && afterConfig===await snapshot(),
      'Rotation de la clé du même projet sans affecter le stock ni la file locale');
    await clear();
    const afterRotation=clone((await DB.autoBackupToStorage()).data);
    afterRotation.settings.find(s=>s.key==='supabase_key').value='ancienne';
    await DB.restoreFromBackup({data:afterRotation});
    check((await DB.dbGetByKey('settings','supabase_key')).value==='rotation',
      'Restauration du même projet sans réactivation de l’ancienne clé');
  } catch(error) { failures.push(error.stack||error.message); }
  await fetch('/results',{method:'POST',body:JSON.stringify({passed,failures})});
})();
