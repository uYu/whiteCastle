import assert from 'node:assert/strict';

// Select a whole-die allowance once; callers retain it across linked choices.
export function wholeDieBudgetMs(protocol:any,controller:string,round:number):number {
 const value=protocol.roundBudgetsMs?.[controller]?.[round]??protocol.budgetMs;
 assert.ok(Number.isInteger(value)&&value>0&&value<=10000,'Invalid whole-die budget');
 return value;
}
