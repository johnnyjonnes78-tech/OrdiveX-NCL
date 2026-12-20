// Données fictives uniquement. Vérifie que la concordance du total ne masque pas un écart.
'use strict';
const assert=require('node:assert/strict');
const {compare}=require('./stock-project-diff.cjs');
const snap=data=>({data:Object.fromEntries(Object.entries(data).map(([k,v])=>[k,JSON.stringify(v)]))});
const previous={products:[{id:1},{id:2}],
  stock:[{id:1,productId:1,quantity:3},{id:2,productId:2,quantity:5}],
  lots:[{id:1,productId:1,quantity:3,status:'active'},{id:2,productId:2,quantity:5,status:'active'}],
  sales:[],saleItems:[],movements:[],returns:[]};
const next=structuredClone(previous);
next.sales.push({id:3,status:'completed'});
next.saleItems.push({id:4,saleId:3,productId:1,quantity:3},{id:5,saleId:3,productId:2,quantity:2});
next.returns.push({id:6,saleId:3,status:'approved',items:[{saleItemId:5,productId:2,quantity:1}]});
next.movements.push({id:7,productId:1,type:'EXIT',reference:'SALE-3',quantity:-3},
  {id:8,productId:2,type:'EXIT',reference:'SALE-3',quantity:-2},
  {id:9,productId:2,type:'RETURN',reference:'RET-00006',quantity:1});
for (const rows of [next.stock,next.lots]) {rows[0].quantity=0;rows[1].quantity=4;}
const result=compare(snap(previous),snap(next));
assert.deepEqual(result.ecarts,{});
assert.deepEqual(result.nouveauxSoldesNuls,{nombre:1,depart:3,vendu:3,retourne:0});
assert.equal(result.arrivee,4);
const cases=[
  d=>{for(const rows of [d.stock,d.lots]){rows[0].quantity++;rows[1].quantity--;}},
  d=>{d.lots[1].quantity++;},
  d=>{d.movements[0].reference='SALE-2';},
  d=>{d.movements.push({...d.movements[2],id:10});},
  d=>{d.returns[0].items[0].saleItemId=4;},
  d=>{d.returns[0].status='pending';},
  d=>{d.products.pop();},
  d=>{d.saleItems.pop();},
  d=>{d.sales[0].status='annulled';},
  d=>{d.stock.pop();}
];
for(const alter of cases) {
  const changed=structuredClone(next);
  alter(changed);
  assert(Object.keys(compare(snap(previous),snap(changed)).ecarts).length>0);
}
console.log('Rapprochement vérifié. Un cas conforme et',cases.length,'cas en écart détectés.');
