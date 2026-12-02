const test=require('node:test');
const assert=require('node:assert/strict');
const {mackenziePhrases,TapPhraseDeck}=require('../dist/phrases.js');

function seededRandom(seed) {
  return ()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
}

test('phrase corpus stays intact while shuffled cycles retain original source indices',()=>{
  const original=mackenziePhrases.slice();
  const deck=new TapPhraseDeck(mackenziePhrases,seededRandom(12));
  const drawn=deck.take(500);
  assert.equal(drawn.length,500);
  assert.equal(new Set(drawn.map(item=>item.sourceIndex)).size,500);
  assert.equal(new Set(drawn.map(item=>item.prompt)).size,500);
  assert.ok(drawn.some((item,index)=>item.sourceIndex!==index));
  for(const item of drawn) assert.equal(item.prompt,original[item.sourceIndex]);
  assert.deepEqual(mackenziePhrases,original);
});

test('peeks and partial takes preserve a reserved plan without consuming previews',()=>{
  const deck=new TapPhraseDeck(['a','b','c','d','e'],seededRandom(8));
  const plan=deck.peek(5);
  assert.deepEqual(deck.peek(),plan.slice(0,1));
  assert.deepEqual(deck.peek(5),plan);
  assert.deepEqual(deck.take(2),plan.slice(0,2));
  assert.deepEqual(deck.peek(3),plan.slice(2));
  assert.deepEqual(deck.take(3),plan.slice(2));
});

test('a plan spanning a refill stays stable and each shuffled cycle uses every phrase once',()=>{
  const deck=new TapPhraseDeck(['a','b','c','d','e'],seededRandom(19));
  const first=deck.take(3),plan=deck.peek(5);
  assert.deepEqual(deck.peek(2),plan.slice(0,2));
  assert.deepEqual(deck.take(1),plan.slice(0,1));
  assert.deepEqual(deck.peek(4),plan.slice(1));
  assert.deepEqual(deck.take(4),plan.slice(1));
  const rest=deck.take(2);
  const all=[...first,...plan,...rest];
  assert.equal(new Set(all.slice(0,5).map(item=>item.sourceIndex)).size,5);
  assert.equal(new Set(all.slice(5,10).map(item=>item.sourceIndex)).size,5);
  assert.notEqual(all[4].sourceIndex,all[5].sourceIndex);
});

test('refills avoid an adjacent duplicate both after exhaustion and during a peek',()=>{
  for(const reserveAcrossBoundary of [false,true]) {
    const values=[0.9,0,0];
    const deck=new TapPhraseDeck(['a','b'],()=>values.shift() ?? 0.5);
    assert.equal(deck.take()[0].prompt,'a');
    if(reserveAcrossBoundary) {
      const preview=deck.peek(2);
      assert.deepEqual(preview.map(item=>item.prompt),['b','a']);
      assert.deepEqual(deck.take(2),preview);
    } else {
      assert.equal(deck.take()[0].prompt,'b');
      assert.equal(deck.take()[0].prompt,'a');
    }
  }
});

test('different random streams generate different orders and many complete cycles stay unique',()=>{
  const a=new TapPhraseDeck(mackenziePhrases,seededRandom(5));
  const b=new TapPhraseDeck(mackenziePhrases,seededRandom(6));
  assert.notDeepEqual(a.peek(30),b.peek(30));
  let previous=null;
  for(let cycle=0;cycle<8;cycle++) {
    const drawn=a.take(500);
    assert.equal(new Set(drawn.map(item=>item.sourceIndex)).size,500);
    assert.notEqual(drawn[0].sourceIndex,previous);
    previous=drawn.at(-1).sourceIndex;
  }
});

test('deck owns its input and returns snapshots rather than mutable queue entries',()=>{
  const items=['a','b','c'],deck=new TapPhraseDeck(items,()=>0.9);
  items[0]='changed';
  const preview=deck.peek();preview[0].prompt='changed';preview[0].sourceIndex=99;
  assert.deepEqual(deck.take(),[{prompt:'a',sourceIndex:0}]);
});

test('zero draws are no-ops, single-item cycles work, and invalid requests fail explicitly',()=>{
  let calls=0;
  const deck=new TapPhraseDeck(['only'],()=>{calls++;return 0;});
  assert.deepEqual(deck.peek(0),[]);assert.deepEqual(deck.take(0),[]);assert.equal(calls,0);
  assert.deepEqual(deck.take(),[{prompt:'only',sourceIndex:0}]);
  assert.deepEqual(deck.take(),[{prompt:'only',sourceIndex:0}]);
  for(const count of [-1,0.5,NaN,Infinity,2]) assert.throws(()=>deck.peek(count),RangeError);
  for(const items of [[],null,['valid',7]]) assert.throws(()=>new TapPhraseDeck(items),TypeError);
  assert.throws(()=>new TapPhraseDeck(['a'],5),TypeError);
  for(const value of [-0.1,1,NaN,Infinity])
    assert.throws(()=>new TapPhraseDeck(['a','b'],()=>value).peek(),RangeError);
});
