// Profil de test neuf et isolé. Arrêt du navigateur au milieu d'une écriture
// IndexedDB, après lecture du nouveau solde et avant la validation de la transaction.
(async()=>{
  if (location.hostname !== '127.0.0.1' || !window.failures) return;
  const passed=[];
  const test=(condition, message)=>{ if (!condition) throw Error(message); passed.push(message); };
  const tables=['products','lots','stock','movements','sales','saleItems','syncQueue'];
  try {
    HTMLAnchorElement.prototype.click=()=>{};
    const database=await DB.initDB();
    DB.AppState.currentUser={id:1,role:'admin',name:'TEST'};
    DB.AppState._confirmedOffline=true;
    if (location.hash !== '#reopen') {
      const pid=await DB.dbAdd('products',{name:'ABC',code:'QA',status:'active',salePrice:10});
      await StockLedger.commit([pid],ctx=>ctx.receive(pid,12,{}, {subType:'PURCHASE'}));
      const first=await DB.autoBackupToStorage();
      const sale={id:StockLedger.id(),status:'completed',date:new Date().toISOString(),itemCount:1,total:40};
      await commitSaleStock(sale,[{productId:pid,name:'ABC',saleMode:'box',qty:4,unitPrice:10,total:40}]);
      const second=JSON.parse(JSON.stringify(await DB.autoBackupToStorage()));
      test(first.data.stock[0].quantity===12 && second.data.stock[0].quantity===8,'Deux sauvegardes distinctes');
      // Replacer la caisse dans le premier état pour tester la restauration du second.
      await new Promise((resolve,reject)=>{
        const tx=database.transaction(tables,'readwrite',{durability:'strict'});
        for (const name of tables) tx.objectStore(name).clear();
        tx.oncomplete=resolve;
        tx.onabort=()=>reject(tx.error);
      });
      await DB.restoreFromBackup(first);
      const before=await DB.readSnapshot(tables);
      // Cette instrumentation ne fait partie que du test. Elle garde la transaction
      // ouverte jusqu'à la fermeture forcée sans altérer les données écrites.
      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function(...args) {
        const req=add.apply(this,args);
        if (this.name==='stock') {
          const store=this;
          req.addEventListener('success',()=>{
            const observe=store.get(req.result);
            observe.onsuccess=()=>{
              if (observe.result?.quantity!==8) return;
              let waiting=true;
              const hold=()=>{
                const read=store.get(req.result);
                read.onsuccess=()=>{ if (waiting) hold(); };
              };
              hold();
              setTimeout(()=>{waiting=false;},10000);
              fetch('/interrupt',{method:'POST',body:JSON.stringify({before,checksum:second.checksum})}).catch(()=>{});
            };
          });
        }
        return req;
      };
      await DB.restoreFromBackup(second);
      throw Error('La fermeture forcée attendue ne s’est pas produite');
    }
    const actual=await DB.readSnapshot(tables);
    const {before,checksum}=await (await fetch('/reference',{method:'POST'})).json();
    const different=tables.filter(table=>JSON.stringify(actual[table])!==JSON.stringify(before[table]));
    test(!different.length,'Sept tables identiques au témoin externe après fermeture forcée' +
      (different.length?' — écarts sur '+different.join(', '):''));
    test(actual.stock[0].quantity===12 && actual.lots[0].quantity===12 && actual.sales.length===0 &&
      actual.syncQueue.length===2,'Stock de 12 et deux opérations conservés sans vente partielle');
    const emergency=await localSnapshot('emergency/');
    test(emergency?.data.stock[0].quantity===12 && emergency.checksum===await backupFingerprint(emergency.data),
      'Copie de secours disponible et empreinte valide après redémarrage');
    const retry=await localSnapshot('latest/');
    test(!!checksum && retry?.checksum===checksum && checksum===await backupFingerprint(retry.data),
      'Petite sauvegarde automatique vérifiée après arrêt brutal avec une empreinte externe');
    await DB.restoreFromBackup(retry);
    await DB.restoreFromBackup(retry);
    const after=await DB.readSnapshot(tables);
    test(after.stock[0].quantity===8 && after.lots[0].quantity===8 && after.sales.length===1 &&
      after.saleItems.length===1 && after.movements.length===2 && after.syncQueue.length===3,
      'Deux reprises, un seul ticket, un seul débit de 4 et trois opérations à transmettre');
  } catch(error) { failures.push(error.stack||error.message); }
  await fetch('/results',{method:'POST',body:JSON.stringify({passed,failures})});
})();
