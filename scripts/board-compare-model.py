"""Shared public-board value; pair preference is V(A)-V(B).

The absolute terminal-outcome loss anchors the same scalar; no component-score
targets or action decoder. Only completed current-action public afterstates.
"""
import torch
from torch import nn
from douzero_model import BoardQ, boards_tensor


class BoardValue(BoardQ):
    def __init__(self):
        super().__init__()
        for name in ['action_kind','action_numeric','position','reference','pool','decoder','q']:
            delattr(self,name)
        self.value=nn.Sequential(nn.Linear(128,128),nn.ReLU(),nn.Linear(128,1))

    def forward(self,boards,padding):
        return self.value(self.encode(boards,padding)[:,0]).squeeze(-1)

    @torch.inference_mode()
    def evaluate(self,boards,chunk=16):
        result=[]
        for start in range(0,len(boards),chunk):
            b,p=boards_tensor(boards[start:start+chunk]);result.extend(self(b,p).tolist())
        return result
