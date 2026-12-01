import assert from 'node:assert/strict';

export function decodePairedChoice(values) {
  let i=0;
  const take=()=>values[i++];
  assert.equal(take(),1,'paired choice trace version');
  const original=take(), selected=take(), worlds=take(), rollouts=take(), interrupted=take(), elapsedMs=take();
  const rows=Array.from({length:take()},()=>({
    edge:take(),group:take(),visits:take(),treeMean:take(),samples:take(),meanMargin:take(),
    pairedDelta:take(),pairedSE:take(),priorWeight:take(),decisionDelta:take(),exact:Boolean(take())
  }));
  const fields=['groups','expanded','generated','inserted','duplicates','elapsedMs'];
  const proposal=Object.fromEntries(fields.map(key=>[key,take()]));
  assert.equal(i,values.length,'paired choice trace length');
  return {original,selected,worlds,rollouts,interrupted,elapsedMs,rows,proposal};
}
