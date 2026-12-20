// Ce script est servi uniquement par stock-browser.cjs sur une origine jetable.
(async () => {
  if (location.hostname !== '127.0.0.1' || !window.failures) return;
  const passed = [];
  const check = (ok, label) => {
    if (!ok) throw new Error(label);
    passed.push(label);
  };
  async function rejected(promise, label) {
    try { await promise; } catch (error) { check(true, label); return; }
    throw new Error(label);
  }
  const stock = async pid => (await DB.dbGetAll('stock', 'productId', pid))[0];
  const lots = pid => DB.dbGetAll('lots', 'productId', pid);
  const receipt = (pid, n, data = {}) => StockLedger.commit([pid], ctx =>
    ctx.receive(pid, n, data, { subType: 'PURCHASE' }));
  const make = code => DB.dbAdd('products', { code, name: code, status: 'active', salePrice: 50 });
  try {
    await DB.initDB();
    DB.AppState.currentUser = { id: 1, role: 'admin', name: 'TEST' };
    await DB.configureSupabase('https://fictive.supabase.co', 'test');
    const pid = await make('TEST1');
    check(Number.isSafeInteger(pid) && pid > 0, 'Identifiant produit');
    await receipt(pid, 12, { expiryDate: '2031-01-01' });
    await Promise.all([receipt(pid, 5), receipt(pid, 8)]);
    check((await stock(pid)).quantity === 25, '12 + 5 + 8 simultanés = 25');
    check((await lots(pid)).reduce((s, l) => s + l.quantity, 0) === 25, 'Conservation des lots');
    const sent = await stock(pid);
    await receipt(pid, 4);
    await StockSync.merge('stock', [sent], 'ack');
    const latest = await stock(pid);
    check(latest.quantity === 29 && latest._synced === false, 'Accusé tardif préserve la nouvelle saisie');
    await StockSync.merge('stock', [latest], 'ack');
    await StockSync.merge('stock', [{ id: sent.id, productId: pid, quantity: 0, updatedAt: 1 }]);
    check((await stock(pid)).quantity === 29, 'Ancien zéro ignoré');
    await rejected(StockLedger.commit([pid], ctx => {
      ctx.receive(pid, 7, {}, { subType: 'TEST' });
      ctx.add('products', { code: 'TEST1' });
    }), 'Contrainte unique annule le lot complet');
    check((await stock(pid)).quantity === 29 && (await lots(pid)).length === 4 &&
      (await DB.dbGetAll('movements')).length === 4, 'Aucune écriture partielle');
    await rejected(StockLedger.commit([pid], ctx => ctx.adjust(pid, 25, 0, {})), 'Refus inventaire obsolète');
    await rejected(StockLedger.commit([pid], ctx => ctx.adjust(pid, 29, '', {})), 'Champ vide refusé');
    const prod = await DB.dbGet('products', pid);
    await DB.dbPut('products', { ...prod, expiryDate: '2024-01-01' });
    check((await lots(pid)).some(l => l.expiryDate === '2031-01-01'), 'Dates des lots préservées');
    const reserve = await receipt(pid, 10, {location:'reserve'});
    await StockLedger.transfer(reserve, 6);
    check((await stock(pid)).quantity === 39 && (await DB.dbGet('lots', reserve.id)).quantity === 4, 'Transfert partiel');
    await rejected(StockLedger.transfer(reserve, 2), 'Refus transfert périmé');
    const invoice = { id: StockLedger.id(), status:'validated', invoiceNumber:'T1', items:[
      {productId: pid, quantity: 2, lotNumber:'A'}, {productId: pid, quantity:3, lotNumber:'B'}] };
    await postInvoice(invoice);
    check((await stock(pid)).quantity === 44, 'Facture multi-lots');
    await rejected(postInvoice(invoice), 'Doublon facture annulé');
    window.renderInvoices = () => {};
    await _unvalidateInvoiceImpl(invoice.id);
    check((await stock(pid)).quantity === 39 && (await DB.dbGet('invoices',invoice.id)).status === 'draft', 'Annulation liée aux bons lots');
    await processImportCSV('Code;Nom;Prix vente;Quantité\nC1;Test C;20;50\nC2;Test D;10;30');
    const c = (await DB.dbGetAll('products')).find(p => p.code === 'C1');
    check(c && (await stock(c.id)).quantity === 50 && !c._synced, 'Stock initial CSV catalogue');
    await processImportCSV('Code;Nom;Prix vente;Quantité\nC1;Test C;20;2');
    check((await stock(c.id)).quantity === 50, 'Réimport catalogue sans diminution');
    const quick = document.createElement('table');
    quick.innerHTML = '<tbody id="bulk-products-tbody"><tr><td><input data-col="name" value="Quick">' +
      '<input data-col="salePrice" value="20"><input data-col="quantity" value="12">' +
      '<input data-col="expiryDate" value="2031-02-01"></td></tr></tbody>';
    document.body.appendChild(quick);
    await submitBulkProducts();
    const fast = (await DB.dbGetAll('products')).find(p => p.name === 'Quick');
    check(fast && (await stock(fast.id)).quantity === 12, 'Saisie rapide');
    await submitBulkProducts();
    check((await DB.dbGetAll('products')).filter(p=>p.name === 'Quick').length === 1, 'Doublon de saisie rapide bloqué');
    const empty = await make('EMPTY');
    await StockLedger.commit([empty], ctx => ctx.receive(empty, 0, {}, { subType: 'INITIAL_STOCK' }));
    await AlertsEngine.checkStockAlerts();
    await receipt(empty, 7);
    await AlertsEngine.checkStockAlerts();
    check(!(await DB.dbGetAll('alerts')).some(a => a.productId === empty && a.type === 'RUPTURE' && a.status === 'unread'), 'Alerte levée après réapprovisionnement');
    const groupLot = (await lots(empty))[0];
    await destroyStockGroups([{productId:empty,totalQuantity:7,lotIds:[groupLot.id],expiryDate:groupLot.expiryDate}]);
    check((await stock(empty)).quantity === 0 && (await DB.dbGet('lots',groupLot.id)).status === 'destroyed', 'Destruction tracée');
    const bad = buildStockRows([prod], [], await lots(pid), [])[0];
    check(bad.stockMismatch && bad.currentStock === null, 'Ligne absente distincte de zéro');
    const onsale = await make('POS');
    await receipt(onsale, 5);
    await receipt(onsale, 10);
    const split = await StockLedger.commit([onsale], ctx => ctx.withdraw(onsale, 12, ctx.lots(onsale), {subType:'SALE'}));
    const item = {productId:onsale, quantity:1, saleMode:'box', stockUnitFactor:12, lotAllocations:split};
    await StockLedger.commit([onsale], ctx => StockLedger.restock(ctx, item, 1, 0, {subType:'SALE_CANCEL'}));
    check((await stock(onsale)).quantity === 15 && (await lots(onsale)).map(l=>l.quantity).sort((a,b)=>a-b).join(',')==='5,10', 'Restauration multi-lots et conversion en unités');
    const cart = [{productId:onsale, name:'POS', saleMode:'box', qty:5, total:250, unitPrice:50}];
    const ticket = {id:StockLedger.id(), status:'completed', date:new Date().toISOString(), itemCount:1, total:250};
    await commitSaleStock(ticket, cart);
    const line = (await DB.dbGetAll('saleItems','saleId',ticket.id))[0];
    check(line && (await stock(onsale)).quantity === 10, 'Ticket et débit de caisse');
    await rejected(commitSaleStock(ticket, cart), 'Double validation du ticket bloquée');
    const brokenId = StockLedger.id();
    await rejected(commitSaleStock({...ticket,id:brokenId}, [{...cart[0],qty:99}]), 'Vente insuffisante annulée');
    check(!await DB.dbGet('sales',brokenId) && (await stock(onsale)).quantity === 10, 'Échec de caisse sans ticket ni débit');
    UI.formatCurrency = n => String(n);
    const selected = [{saleItemId:line.id, productId:onsale, quantity:3, unitPrice:50}];
    await processReturn(ticket.id, selected, 'test');
    check((await stock(onsale)).quantity === 13, 'Retour partiel');
    await rejected(processReturn(ticket.id, selected, 'test'), 'Retour supérieur au solde interdit');
    const orderId = await DB.dbAdd('purchaseOrders', {orderNumber:'BC1', status:'sent',
      items:[{productId:onsale,productName:'POS',quantity:2,unitPrice:1}]});
    window._currentReceiveOrder = await DB.dbGet('purchaseOrders', orderId);
    Object.assign(window._currentReceiveOrder.items[0], {_recvQty:2,_recvLot:'BC-L',_recvExpiry:'2030-01-02',_recvConform:'1'});
    await _confirmReceiveOrderImpl(orderId);
    check((await stock(onsale)).quantity === 15 && (await DB.dbGet('purchaseOrders',orderId)).status==='received', 'Réception du bon de commande');
    await _confirmReceiveOrderImpl(orderId);
    check((await stock(onsale)).quantity === 15, 'Réception unique');
    const incoming = {productId:onsale,quantity:6,lotNumber:'NEW',unitPrice:150};
    await recordStockEntry(incoming, null, null, {id:StockLedger.id(),invoiceNumber:'F-ENTREE',status:'validated'});
    check((await stock(onsale)).quantity === 21, 'Entrée liée à une facture');
    await rejected(recordStockEntry({...incoming,productId:null}), 'Produit manquant refusé');
    const input = document.createElement('input');
    const csv = new File(['Code;Nom;Quantité;Lot\\nPOS;POS;4;L9'.replace('\\n','\n')], 'test.csv');
    const complete = new Promise((resolve, reject) => {
      UI.toast = (msg,level) => { if (level === 'success') resolve(); if (level === 'error') reject(new Error(msg)); };
    });
    await importStockCsv({target:{files:[csv]}});
    await complete;
    UI.toast = () => {};
    check((await stock(onsale)).quantity === 25, 'CSV Stock ajoute au lieu de remplacer');
    const pending = await stock(pid);
    await StockSync.merge('stock', [pending], 'ack');
    await StockSync.merge('stock', [{ id: sent.id, productId: empty, quantity: 0, updatedAt: Date.now()+99999 }]);
    const final = await stock(pid);
    check(final.quantity === 39 && final._stockConflict, 'Collision interproduits isolée');
    const net = await make('CLOUD');
    await receipt(net, 8);
    const remote = new Map();
    const fakeSB = {from() {
      let action, data;
      const filters = [];
      return {
        upsert(rows, options) { if (!options.ignoreDuplicates) throw Error('upsert non protégé'); action='insert'; data=rows; return this; },
        update(row) { action='update'; data=row; return this; },
        select() {return this;},
        in(field,ids) {this.field=field; this.ids=ids; return this;},
        eq(k,v) {filters.push([k,v]);return this;},
        abortSignal() {
          if (action==='insert') {
            const inserted = data.filter(r=>!remote.has(r.id));
            inserted.forEach(r=>remote.set(r.id,r));
            return Promise.resolve({data:inserted});
          }
          const found = [...remote.values()].filter(r=>(!this.ids || this.ids.includes(r[this.field])) &&
            filters.every(([k,v])=>r[k]===v));
          if (action==='update') found.forEach(r=>Object.assign(r,data));
          return Promise.resolve({data:found});
        }
      };
    }};
    async function push(productId = net, held = new Set()) {
      const row = await stock(productId);
      await StockSync.send(fakeSB,'stock',[{id:row.id,productId,quantity:row.quantity,updatedAt:row._updatedAt}],[row],held);
      return remote.get(row.id);
    }
    check((await push()).quantity === 8 && (await stock(net))._synced, 'Insertion protégée au serveur simulé');
    await receipt(net, 3);
    const onServer = await push();
    check(onServer.quantity === 11, 'Mise à jour conditionnelle');
    onServer.quantity = 19;
    onServer.updatedAt += 100;
    await receipt(net, 1);
    await push();
    check(onServer.quantity === 19 && (await stock(net)).quantity === 12 && (await stock(net))._stockConflict, 'Écriture concurrente protégée des deux côtés');
    const legacy = await make('LEGACY');
    // Reproduit une ancienne base sans updatedAt, avec clé auto-incrémentée.
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['stock','lots'],'readwrite');
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
      tx.objectStore('stock').add({id:72, productId:legacy, quantity:12, _synced:true, _updatedAt:100});
      tx.objectStore('lots').add({id:73, productId:legacy, quantity:12, status:'active', _synced:true, _updatedAt:100});
    });
    remote.set(72,{id:72,productId:legacy,quantity:12,updatedAt:100});
    await receipt(legacy,3);
    check((await stock(legacy))._serverVersion === 100 && (await push(legacy)).quantity === 15 &&
      (await stock(legacy)).id === 72, 'Identifiant et version historiques conservés');
    await StockSync.merge('stock', [{id:74,productId:legacy,quantity:0,updatedAt:Date.now()+5000}]);
    check((await stock(legacy)).quantity===15 && (await stock(legacy))._stockConflict, 'Second total distant isolé');
    await rejected(receipt(legacy,1), 'Écritures bloquées sur le produit en conflit');
    const unseen = await make('UNSEEN');
    await receipt(unseen,6);
    remote.set(75,{id:75,productId:unseen,quantity:7,updatedAt:101});
    const held = new Set();
    await push(unseen,held);
    check(held.has(unseen) && (await stock(unseen))._stockConflict &&
      [...remote.values()].filter(r=>r.productId===unseen).length===1, 'Pas de deuxième stock sur poste neuf');
    const fromZero = await make('START');
    await StockLedger.commit([fromZero], ctx => ctx.receive(fromZero, 0, {}, {subType:'INITIAL_STOCK'}));
    const staleZero = await stock(fromZero);
    await receipt(fromZero,12);
    await StockSync.merge('stock',[staleZero],'ack');
    check((await stock(fromZero)).quantity===12 && !(await stock(fromZero))._synced &&
      (await lots(fromZero))[0].quantity===12,'Accusé du zéro initial reçu après entrée de 12');
    await rejected(DB.dbBulkPut('stock',[staleZero]), 'Import massif direct interdit');
    const can = Auth.can;
    Auth.can = () => false;
    await rejected(receipt(fromZero,2), 'Droits insuffisants');
    Auth.can = can;
    check((await stock(fromZero)).quantity===12, 'Aucun changement après refus de permission');
    const orphan = await make('ORPHAN');
    await StockSync.merge('stock',[{id:76, productId:orphan, quantity:8,updatedAt:102}]);
    await destroyStockGroups([{productId:orphan,totalQuantity:8,isOrphan:true,expiryDate:'2020-01-01'}]);
    check((await stock(orphan)).quantity===0 && (await lots(orphan))[0].destroyedQty===8,
      'Destruction volontaire et tracée du stock historique sans lot');
    const unmatched = await make('UNMATCHED');
    await StockSync.merge('lots',[{id:77,productId:unmatched,status:'active',quantity:10,updatedAt:110}]);
    await rejected(receipt(unmatched,1), 'Stock absent avec lots actifs à vérifier');
    await bulkRepairStockLots();
    check(!await stock(unmatched) && (await lots(unmatched))[0].quantity===10, 'Contrôle sans reconstruction automatique');
    const duo = await make('DEUX_POSTES');
    const synced = {id:80,productId:duo,quantity:20,updatedAt:100};
    await StockSync.merge('stock',[synced]);
    const lowered = {...synced,quantity:0,updatedAt:200,lastMovementId:81};
    await StockSync.merge('stock',[lowered]);
    const waiting = await stock(duo);
    check(waiting.quantity===20 && waiting._stockConflict==='waiting', 'Zéro distant récent sans mouvement suspendu');
    loadPOSStock([waiting], []);
    check(needsStockCheck({id:duo}), 'Caisse signale le mouvement en attente');
    const operation = {productId:duo,id:81,quantity:-20,stockAfter:0,date:new Date(200).toISOString(),updatedAt:200};
    await StockSync.merge('movements',[{...operation,id:82,stockAfter:5}]);
    check((await stock(duo)).quantity===20, 'Mouvement distinct ignoré');
    await StockSync.merge('movements',[operation]);
    check((await stock(duo)).quantity===0 && !(await stock(duo))._stockConflict, 'Sortie distante confirmée après le stock');
    await StockSync.merge('stock',[{...synced,updatedAt:300}]);
    await StockSync.merge('movements',[{...operation,id:83,quantity:-6,stockAfter:14,date:new Date(400).toISOString(),updatedAt:400}]);
    await StockSync.merge('stock',[{...synced,quantity:14,updatedAt:400,lastMovementId:83}]);
    check((await stock(duo)).quantity===14 && !(await stock(duo))._stockConflict, 'Sortie distante confirmée avant le stock');
    await StockSync.merge('movements',[{id:84,productId:duo,quantity:-3,note:'Stock 14 → 11',date:new Date(500).toISOString(),updatedAt:500}]);
    await StockSync.merge('stock',[{...synced,quantity:11,updatedAt:500}]);
    check((await stock(duo)).quantity===11, 'Compatibilité serveur sans nouvelles colonnes');
    const duplicate = await make('DOUBLON');
    await StockSync.merge('stock',[{...synced,id:85,productId:duplicate},{...synced,id:86,productId:duplicate,quantity:0}]);
    check((await stock(duplicate))._stockConflict, 'Doublon distant détecté au premier chargement');
    const doc = {id:StockLedger.id(),status:'validated',invoiceNumber:'PART',items:[
      {productId:fromZero,quantity:3,lotNumber:'I1'}, {productId:fromZero,quantity:2,lotNumber:'I2'}]};
    await postInvoice(doc);
    await StockLedger.commit([fromZero],ctx => ctx.withdraw(fromZero,1,
      ctx.lots(fromZero).filter(l=>l.lotNumber==='I2'),{subType:'SALE'}));
    await _unvalidateInvoiceImpl(doc.id);
    check((await stock(fromZero)).quantity===16 && (await DB.dbGet('invoices',doc.id)).status==='validated' &&
      (await lots(fromZero)).find(l=>l.lotNumber==='I1').quantity===3, 'Annulation refusée sans toucher aux autres lots');
    const delivered = _parseSupplierDeliveryCSV('Désignation;Qté commandée;Qté livrée\n"Crème; test";10;4');
    check(delivered.rows[0]?.quantity===4 && delivered.rows[0].name==='Crème; test','CSV fournisseur avec séparateur dans le nom');
    check(!!_parseSupplierDeliveryCSV('Désignation;Qté commandée;Qté livrée\nTest;10;').error,
      'Quantité livrée vide distincte de la commande');
    await rejected(DB.dbDelete('stock',80), 'Suppression directe interdite');
    const form = document.createElement('form');
    form.id='product-form';
    form.innerHTML='<input name="code" value="F1"><input name="name" value="Classique"><input name="salePrice" value="50">' +
      '<input name="expiryDate" type="date" value="2031-12-30"><input name="category" value="Test">';
    document.body.appendChild(form);
    await submitProduct();
    const classic = (await DB.dbGetAll('products')).find(p=>p.code==='F1');
    check(classic && !(await stock(classic.id)), 'Création classique sans faux stock à zéro');
    const app = document.getElementById('app-content');
    const modal = document.createElement('div');
    document.body.appendChild(modal);
    Object.assign(UI, {
      loading() {}, formatDate:d=>d, expiryBadge:d=>d, stockBadge:n=>String(n),
      modal(title,content) { modal.innerHTML=content; }, closeModal() { modal.innerHTML=''; },
      table(target,cols,rows) {
        target.innerHTML=rows.map(r=>cols.map(col=>col.render ? col.render(r) : r[col.key]).join(' ')).join('<br>');
      }
    });
    const missingPid = 97007;
    const suspended = {id:97008,status:'inactive'};
    const isolatedBalance = {id:97009,productId:missingPid,quantity:15,updatedAt:450};
    const stray = {id:97010,productId:missingPid,quantity:15,status:'active',location:'reserve',updatedAt:450};
    const synthetic = StockLedger.unlinked([suspended],[isolatedBalance,{productId:suspended.id,quantity:4}],
      [stray,{...stray,productId:97011}]);
    check(synthetic.length === 2 && synthetic[0].units === 15 && synthetic[0].lotUnits === 15 &&
      synthetic[1].balances === 0 && synthetic[1].lotUnits === 15,
      'Références sans fiche, soldes et lots séparés, fiches inactives préservées');
    check(reserveLotsForTransfer([suspended],[stray,{...stray,productId:suspended.id}]).length === 0,
      'Transfert groupé exclut les lots sans fiche et les produits inactifs');
    await StockSync.merge('stock',[isolatedBalance]);
    await StockSync.merge('lots',[stray]);
    await rejected(DB.dbAdd('products',{id:missingPid,name:'Interdit',code:'UNLINKED'}),
      'Création interdite sur un identifiant associé à un stock sans fiche');
    await renderProducts(app);
    check(app.textContent.includes('référence(s) de stock sans fiche'), 'Catalogue signale les références isolées');
    const selectCatalogue = value => {
      document.getElementById('prod-status').value=value;
      filterProducts();
      return window._filteredProducts.map(p=>p.id);
    };
    const confirmed = selectCatalogue('confirmed');
    check(confirmed.includes(empty) && !confirmed.includes(classic.id) && !confirmed.includes(unmatched),
      'Ruptures confirmées du catalogue sans fiches vierges ni anomalies');
    const catalogueIds = selectCatalogue('rupture');
    check(catalogueIds.includes(classic.id) && catalogueIds.includes(empty) && !catalogueIds.includes(unmatched),
      'Catalogue en rupture avec fiches vierges et sans anomalies');
    check(!app.textContent.includes('⊘') && app.textContent.includes('2031-12-30') && app.textContent.includes('Sans stock initial'),
      'Date de fiche explicite et sans cercle barré');
    await editProductForm(classic.id);
    check(modal.querySelector('[name="expiryDate"]').value==='2031-12-30' &&
      !modal.querySelector('[name="expiryDate"]').readOnly, 'Date de fiche modifiable sans lot');
    UI.closeModal();
    await renderStock(app);
    await bulkRepairStockLots();
    check(document.querySelector('#stock-unlinked details')?.open &&
      document.querySelector('#stock-unlinked tbody').textContent.includes(String(missingPid)) &&
      (await stock(missingPid)).quantity === 15 && (await lots(missingPid))[0].quantity === 15,
      'Contrôle sans réaffectation ni perte sur les lignes sans fiche');
    document.getElementById('stock-filter-status').value='confirmed';
    filterStock();
    check(window._filteredStock.map(p=>p.id).sort().join()===confirmed.sort().join(),
      'Même filtre des ruptures confirmées en stock et au catalogue');
    document.getElementById('stock-filter-status').value='rupture';
    filterStock();
    check(window._filteredStock.map(p=>p.id).sort().join()===catalogueIds.sort().join(),
      'Même filtre rupture en stock et au catalogue');
    document.getElementById('stock-filter-status').value='uninitialized';
    filterStock();
    check(window._filteredStock.some(p=>p.id===classic.id) && !window._filteredStock.some(p=>p.id===empty),
      'Fiche sans stock initial distincte du zéro confirmé');
    await recordStockEntry({productId:classic.id,quantity:7,unitPrice:15,lotNumber:'FC1'});
    check((await stock(classic.id)).quantity===7 && (await lots(classic.id))[0].quantity===7, 'Première entrée sur une fiche existante');
    await window._softRefreshStock();
    check(!window._filteredStock.some(p=>p.id===classic.id), 'Première entrée retire la fiche de la liste sans stock initial');
    const dateCsv = _parseSupplierDeliveryCSV('Produit;N° lot;Date de péremption;Quantité\nTEST DATE;LOT-1;28/11/2031;6');
    check(dateCsv.rows[0]?.expiryDate==='2031-11-28' && dateCsv.rows[0].lotNumber==='LOT-1',
      'Import des colonnes péremption et lot de la facture');
    check(!!_parseSupplierDeliveryCSV('Produit;Lot;Peremption;Quantite\nTest;X;31/02/2030;4').error,
      'Péremption invalide signalée à l’import');
    const datedId=await DB.dbAdd('products',{code:'DATE',name:'TEST DATE',status:'active',category:'Test',salePrice:100});
    const supplierFile = new File(['Code;Produit;Lot;Péremption;Quantité;Prix unitaire\n' +
      'DATE;TEST DATE;LOT-1;28/11/2031;6;20\nARTICLE2;À identifier;LOT-2;2030-03-20;5;20'], 'livraison.csv');
    window._invoicesProducts = await DB.dbGetAll('products');
    await importInvoiceCsv({target:{files:[supplierFile]}});
    const fieldValue = id => document.getElementById(id)?.value;
    check(fieldValue('inv-prod-0')===String(datedId) && fieldValue('inv-lot-0')==='LOT-1' &&
      fieldValue('inv-exp-0')==='2031-11-28', 'Facture CSV préremplie pour un médicament reconnu');
    check(!fieldValue('inv-prod-1') && fieldValue('inv-exp-1')==='2030-03-20' &&
      fieldValue('inv-lot-1')==='LOT-2', 'Date et lot préservés avant la création de la fiche');
    await selectInvoiceProduct(1,datedId);
    check(fieldValue('inv-exp-1')==='2030-03-20' && fieldValue('inv-lot-1')==='LOT-2',
      'Association manuelle de la ligne sans perdre sa péremption');
    document.getElementById('inv-search-0').value='Classique';
    invoiceProductSearch(0);
    check(!fieldValue('inv-prod-0'), 'Recherche sans réutilisation de la référence précédente');
    await selectInvoiceProduct(0,classic.id);
    check(!fieldValue('inv-exp-0') && !fieldValue('inv-lot-0'), 'Nouvelle référence sans les dates du produit précédent');
    UI.closeModal();
    const bill={id:StockLedger.id(),status:'validated',invoiceNumber:'DATES',items:[
      {...dateCsv.rows[0],productId:datedId},
      {productId:datedId,quantity:5,lotNumber:'LOT-2',expiryDate:'2030-03-20'}]};
    await postInvoice(bill);
    await renderProducts(app);
    check(window._productsData.find(p=>p.id===datedId)._closestExpiry==='2030-03-20' &&
      !selectCatalogue('rupture').includes(classic.id),'Catalogue actualisé avec la première échéance et les entrées');
    await viewProduct(datedId);
    check(modal.textContent.includes('2030-03-20'), 'Détail cohérent avec le catalogue');
    await editProductForm(datedId);
    check(modal.querySelector('[name="expiryDate"]').value==='2030-03-20' &&
      modal.textContent.includes('LOT-2'), 'Modification affiche le bon lot de la facture');
    const lotSnapshot=JSON.stringify(await lots(datedId));
    modal.querySelector('[name="salePrice"]').value='120';
    await updateProduct(datedId);
    const changed=await DB.dbGet('products',datedId);
    check(changed.salePrice===120 && !changed.expiryDate && (await stock(datedId)).quantity===11 &&
      JSON.stringify(await lots(datedId))===lotSnapshot,'Modification sans copie de péremption ni écrasement des lots');
    await editProductForm(datedId);
    modal.querySelector('#edit-catalogue-expiry').value='2034-01-01';
    await updateProduct(datedId);
    await editProductForm(datedId);
    check(modal.querySelector('#edit-catalogue-expiry').value==='2034-01-01' &&
      modal.querySelector('#edit-lot-expiry').value==='2030-03-20' && JSON.stringify(await lots(datedId))===lotSnapshot,
      'Péremption de fiche indépendante des lots');
    UI.closeModal();
    await StockLedger.commit([datedId],ctx=>ctx.withdraw(datedId,5,ctx.lots(datedId).filter(l=>l.lotNumber==='LOT-2'),{subType:'SALE'}));
    await editProductForm(datedId);
    check(modal.querySelector('#edit-lot-expiry').value==='2031-11-28', 'Le lot épuisé laisse place au suivant');
    UI.closeModal();
    const currentLot=(await lots(datedId)).find(l=>l.lotNumber==='LOT-1');
    await DB.dbPut('lots',{...currentLot,status:'blocked'});
    await editProductForm(datedId);
    check(!modal.querySelector('#edit-lot-expiry') && modal.querySelector('#edit-catalogue-expiry').value==='2034-01-01' &&
      (await stock(datedId)).quantity===6,'Lot bloqué exclu des dates actives sans perte physique');
    UI.closeModal();
    const auto = {id:StockLedger.id(),code:'AUTO-PILOTE',name:'Création directe',status:'active'};
    await recordStockEntry({productId:auto.id,quantity:9,lotNumber:'LS1'},auto);
    check((await DB.dbGet('products',auto.id)).code===auto.code && (await stock(auto.id)).quantity===9,
      'Création par entrée directe avec son lot');
    localStorage.setItem('pharma_bad_columns', JSON.stringify({stock:['lastMovementId'],movements:['stockAfter']}));
    // Parcours du véritable ordonnanceur, réseau remplacé sur cette origine jetable.
    const retryId = await make('RETRY');
    await receipt(retryId,9);
    const retryRow = await stock(retryId);
    let loseReply = true;
    const oldClient = getSupabaseClient;
    const oldOnline = NM.isOnline;
    try {
      NM.isOnline = () => true;
      const applied = new Map();
      const sessionId = '00000000-0000-4000-8000-000000000004';
      const oldProject = await DB.terminalStatus({
        rpc:()=>({abortSignal:async()=>({error:{code:'PGRST202'}})}),
        auth:{getSession:async()=>({data:{session:{user:{id:sessionId}}}})}
      });
      check(!oldProject.available && oldProject.uid===sessionId, 'Diagnostic du poste sur un ancien projet');
      let allowed = false;
      getSupabaseClient = async () => ({ rpc(name, { p_op: op }) {
        if (name==='ordivex_terminal_status') return {abortSignal:async()=>({data:{uid:sessionId,enforced:true,allowed}})};
        return { abortSignal: async () => {
          if (!applied.has(op.id)) {
            const rows = op.changes.map(change => change.row);
            for (const row of rows) remote.set(row.id, row);
            applied.set(op.id, { id: op.id, rows });
            if (loseReply && rows.some(row => row.id === retryRow.id)) {
              loseReply = false;
              return { error: { message: 'timeout' } };
            }
          }
          return { data: applied.get(op.id) };
        }};
      }, from(table) {
        if (!StockSync.protects(table)) {
          return { upsert() { return this; }, abortSignal:async () => ({error:null}) };
        }
        const query = fakeSB.from();
        const execute = query.abortSignal.bind(query);
        query.abortSignal = async () => execute();
      }});
      // Le contrôle de poste (_checkSyncAccess) est désactivé depuis le
      // 20/12/2026 (demande explicite : aucun appareil légitime ne doit
      // jamais être bloqué), même quand le registre distant renvoie
      // allowed:false — vérifié directement, sans consommer la simulation
      // de réponse perdue ci-dessous (indépendante de ce contrôle).
      let sawSyncAccessError = false;
      try { await _checkSyncAccess(await getSupabaseClient()); } catch (_) { sawSyncAccessError = true; }
      check(!sawSyncAccessError, 'Contrôle de poste neutralisé — aucun refus même avec allowed:false');
      allowed = true;
      await rejected(DB._internalSyncToSupabase(), 'Le délai dépassé reste visible pour la reprise');
      check(!loseReply && remote.get(retryRow.id).quantity===9 && !(await stock(retryId))._synced &&
        remote.has(retryRow.lastMovementId), 'Réponse perdue après transaction complète, confirmation locale en attente');
      await DB._internalSyncToSupabase();
      const confirmed = await stock(retryId);
      const trace = remote.get(confirmed.lastMovementId);
      check(confirmed._synced && confirmed.quantity===9 && trace?.stockAfter===9 &&
        trace.productId===retryId && Date.parse(trace.date)===remote.get(confirmed.id).updatedAt &&
        remote.has((await lots(retryId))[0].id), 'Reprise complète sans double crédit');
      await receipt(retryId,2);
      await DB._internalSyncToSupabase();
      check(remote.get(retryRow.id).quantity===11 && (await stock(retryId))._synced, 'Nouvelle entrée après reconnexion');
    } finally {
      getSupabaseClient = oldClient;
      NM.isOnline = oldOnline;
    }
    let attempts = 0;
    let outage = true;
    const fakeClient = {auth:{
      async getSession() { return outage ? {error:new Error('network')} : {data:{session:null}}; },
      async signInAnonymously() {
        attempts++;
        await new Promise(resolve=>setTimeout(resolve,15));
        return {data:{session:{user:{id:'test'}}}};
      }
    }};
    const before = [_supabaseInstance, _lastSessionCheck, DB.AppState._confirmedOffline];
    try {
      _supabaseInstance = fakeClient;
      DB.AppState._confirmedOffline = false;
      _lastSessionCheck = 0;
      check(await DB.getSupabaseClient() === null && !attempts, 'Coupure de session sans création automatique d’un autre poste');
      outage = false;
      const clients = await Promise.all(Array.from({length:8},()=>DB.getSupabaseClient()));
      check(clients.every(client=>client===fakeClient) && attempts === 1,
        'Huit demandes simultanées à la reconnexion partagent une seule ouverture de session');
    } finally { [_supabaseInstance, _lastSessionCheck, DB.AppState._confirmedOffline] = before; }
  } catch (error) { failures.push(String(error.stack || error)); }
  await fetch('/results', { method:'POST', body: JSON.stringify({passed, failures}) });
})();
