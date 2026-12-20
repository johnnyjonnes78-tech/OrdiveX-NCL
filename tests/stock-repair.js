// Profil Chrome temporaire. Les quantités et les identifiants sont fictifs.
(async()=>{
  const passed=[];
  const check=(ok,label)=>{if(!ok)throw Error(label);passed.push(label);};
  async function rejected(fn,label){try{await fn();}catch{check(true,label);return;}throw Error(label);}
  const stores=['products','stock','lots','movements','syncQueue','settings'];
  const snapshot=()=>DB.readSnapshot(stores);
  const stable=async()=>JSON.stringify(await snapshot());
  const product=(id)=>({id,name:'Produit '+id,code:'P'+id,status:'active',_synced:true,_updatedAt:100});
  const balance=(id)=>({id:id+100,productId:id,quantity:10,lastMovementId:id+300,_synced:true,_updatedAt:100});
  const lot=(id)=>({id:id+200,productId:id,quantity:10,status:'active',_synced:true,_updatedAt:100});
  const move=(id)=>({id:id+300,productId:id,quantity:10,stockBefore:0,stockAfter:10,date:new Date(100).toISOString(),_synced:true,_updatedAt:100});
  function edit(fn){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(stores,'readwrite');
      tx.onabort=()=>reject(tx.error);
      tx.oncomplete=resolve;
      fn((name,row)=>tx.objectStore(name).put(row),(name,id)=>tx.objectStore(name).delete(id));
    });
  }
  const field=id=>document.getElementById(id);
  try {
    await DB.initDB();
    DB.AppState.currentUser={id:1,role:'admin',name:'Test'};
    const url='https://sandbox.supabase.co';
    await DB.configureSupabase(url,'fictive');
    let sends=0;
    NM.notifyMutation=NM.requestSync=()=>sends++;
    UI.toast=()=>{};
    await edit(put=>{
      for(let id=1;id<=13;id++) {
        put('products',product(id));put('stock',balance(id));put('lots',lot(id));put('movements',move(id));
      }
    });
    const backup=await buildBackup();
    await localSnapshot('latest/'+url,backup);
    await edit((put,remove)=>{
      remove('products',1);
      remove('stock',102);
      remove('lots',203);
      remove('movements',304);
      put('stock',{...balance(5),quantity:0});
      put('stock',{...balance(6),quantity:40});
      put('stock',{...balance(7),quantity:0,_synced:false});
      put('stock',{...balance(8),quantity:0,_updatedAt:102});
      put('stock',{...balance(9),quantity:0,_stockConflict:true});
      const sale={...move(10),id:410,stockBefore:10,stockAfter:7,previousMovementId:310,quantity:-3,date:new Date(200).toISOString()};
      put('movements',sale);
      put('lots',{...lot(10),quantity:7});
      put('stock',{...balance(10),_stockConflict:'waiting',_pendingDecrease:{...balance(10),quantity:7,_updatedAt:200,lastMovementId:410}});
      put('stock',{...balance(11),_stockConflict:'waiting',_pendingDecrease:{...balance(11),quantity:0,_updatedAt:200,lastMovementId:411}});
      put('stock',{...balance(12),lastMovementId:999});
      put('lots',{...lot(13),quantity:2});
      for(let n=10000;n<10509;n++)put('stock',balance(n));
    });
    sends=0;
    const before=await stable();
    const initial=await StockRepair.preview();
    const ids=initial.rows.filter(r=>r.repairable).map(r=>r.id).sort((a,b)=>a-b);
    check(ids.join(',')==='1,2,3,4,5,10,12,13','Seules huit réparations justifiées sont proposées');
    check(initial.rows.length===522 && await stable()===before,'Aperçu sans écriture malgré les 509 références inconnues');
    Auth.can=()=>false;
    await rejected(()=>StockRepair.apply(initial),'Contrôle des permissions au clic');
    Auth.can=()=>true;
    await edit(put=>put('lots',{...lot(2),quantity:5}));
    const concurrent=await stable();
    await rejected(()=>StockRepair.apply(initial),'Détection d’une modification après aperçu');
    check(await stable()===concurrent,'Aucun écrasement des nouvelles données ni écriture partielle');
    await edit(put=>{
      put('lots',lot(2));
      put('syncQueue',{id:'stock:0000000000000001',status:'stock_pending'});
    });
    check((await StockRepair.preview()).count===0,'Protection de la file de stock');
    await edit((put,del)=>del('syncQueue','stock:0000000000000001'));
    const wrong=structuredClone(backup);
    wrong.data.settings.find(s=>s.key==='supabase_url').value='https://autre.supabase.co';
    wrong.checksum=await backupFingerprint(wrong.data);
    await localSnapshot('latest/'+url,wrong);
    check(!(await StockRepair.preview()).hasCopy,'Copie provenant d’une autre pharmacie écartée');
    await localSnapshot('latest/'+url,{...backup,checksum:'tronquee'});
    check(!(await StockRepair.preview()).hasCopy,'Sauvegarde altérée écartée');
    localStorage.setItem('pharma_auto_backup_2026-12-17',JSON.stringify(backup));
    check((await StockRepair.preview()).count===8,'Une copie quotidienne valide permet de remonter avant une anomalie');
    localStorage.removeItem('pharma_auto_backup_2026-12-17');
    await localSnapshot('latest/'+url,backup);
    const candidate=await StockRepair.preview();
    const save=localSnapshot;
    try {
      localSnapshot=async()=>{throw Error('quota');};
      await rejected(()=>StockRepair.apply(candidate),'Stockage indisponible avant correction');
    } finally {localSnapshot=save;}
    check(await stable()===before,'Échec de sauvegarde sans écriture');
    await StockRepair.open();
    check(field('repair-list').querySelectorAll('tbody tr').length===50 && field('repair-export'),'Aperçu paginé et export des cas manuels');
    field('repair-list').querySelector('button').click();
    check(field('repair-list').querySelectorAll('tbody tr').length===100,'Accès aux autres écarts');
    field('repair-apply').click();
    field('repair-apply').click();
    for(let i=0;i<150&&field('repair-apply');i++)await new Promise(r=>setTimeout(r,20));
    check(!field('repair-apply'),'Application du lot depuis le bouton');
    const result=await snapshot();
    const qty=n=>result.stock.find(s=>s.productId===n)?.quantity;
    check(result.products.some(p=>p.id===1) && qty(2)===10 && result.lots.some(l=>l.id===203) &&
      result.movements.some(m=>m.id===304) && qty(5)===10,'Fiche, solde, lot, mouvement et faux zéro restaurés');
    check(qty(6)===40 && qty(7)===0 && qty(8)===0 && qty(9)===0,'Jamais de réduction sur simple comparaison avec la sauvegarde');
    check(qty(10)===7 && qty(11)===10,'Baisse reçue retenue uniquement avec mouvement et lots concordants');
    check(result.stock.find(s=>s.productId===12).lastMovementId===312,'Lien du dernier mouvement rétabli');
    check(result.lots.find(l=>l.id===213).quantity===10,'Restauration du déficit prouvé sur un lot de même version');
    check(result.stock.filter(s=>s.productId>=10000).length===509 && result.products.length===13,'Aucune fiche fictive ni réaffectation des 509 soldes');
    check((await StockRepair.preview()).count===0 && sends===0 && !result.syncQueue.length,'Deuxième passage sans doublon et zéro envoi');
    const recovery=await localSnapshot('before-repair/'+url);
    check(recovery.repair.productIds.length===8 && recovery.checksum===await backupFingerprint(recovery.data) &&
      recovery.data.stock.find(s=>s.productId===5).quantity===0,'Copie locale avant correction relue et vérifiée');
  }catch(error){failures.push(error.stack||error.message);}
  await fetch('/results',{method:'POST',body:JSON.stringify({passed,failures})});
})();
