"""Public-board Transformer and independent complete-current-action Q scorer.

No search targets, future endpoint features, recurrent history, policy/value heads.
The first action token pools a candidate; candidates never attend to each other.
"""
import torch
from torch import nn


def boards_tensor(boards):
    out = torch.zeros(len(boards), max(map(len, boards)), 20)
    pad = torch.ones(out.shape[:2], dtype=torch.bool)
    for i, rows in enumerate(boards):
        out[i, :len(rows)] = torch.tensor(rows)
        pad[i, :len(rows)] = False
    return out, pad


def actions_tensor(actions):
    out = torch.zeros(len(actions), max(map(len, actions)), 7)
    out[:, :, 5:] = -1
    pad = torch.ones(out.shape[:2], dtype=torch.bool)
    for i, rows in enumerate(actions):
        out[i, :len(rows)] = torch.tensor(rows)
        pad[i, :len(rows)] = False
    return out, pad


class BoardQ(nn.Module):
    def __init__(self):
        super().__init__()
        d = 128
        self.fields = nn.ModuleList(nn.Embedding(n, d) for n in [16, 3, 128, 512, 32, 256, 65])
        self.numeric = nn.Linear(12, d)
        self.parent = nn.Linear(d, d, bias=False)
        self.encoder = nn.TransformerEncoder(
            nn.TransformerEncoderLayer(d, 4, 256, dropout=0, batch_first=True),
            2, enable_nested_tensor=False)
        self.action_kind = nn.Embedding(15, d)
        self.action_numeric = nn.Linear(4, d)
        self.position = nn.Embedding(82, d)
        self.reference = nn.ModuleList([nn.Linear(d, d, bias=False) for _ in range(2)])
        self.pool = nn.Parameter(torch.randn(1, 1, d) * .02)
        self.decoder = nn.TransformerDecoder(
            nn.TransformerDecoderLayer(d, 4, 256, dropout=0, batch_first=True), 1)
        self.q = nn.Sequential(nn.Linear(256, 128), nn.ReLU(), nn.Linear(128, 1))

    def encode(self, board, padding):
        x = self.numeric(board[..., 8:])
        for embedding, col in zip(self.fields, [0, 1, 2, 3, 4, 5, 7]):
            index = board[..., col].long()
            if torch.any((index < 0) | (index >= embedding.num_embeddings)):
                raise ValueError(f'Entity column {col} outside categorical vocabulary')
            x = x + embedding(index)
        parent = board[..., 6].long()
        linked = x.gather(1, parent.clamp(min=0).unsqueeze(-1).expand(-1, -1, 128))
        x = x + self.parent(linked) * (parent >= 0).unsqueeze(-1)
        return self.encoder(x, src_key_padding_mask=padding)

    def decode(self, memory, board_padding, actions, action_padding):
        b, length, _ = actions.shape
        x = self.action_kind(actions[..., 0].long()) + self.action_numeric(actions[..., 1:5])
        for col, projection in zip([5, 6], self.reference):
            ref = actions[..., col].long()
            linked = memory.gather(1, ref.clamp(min=0).unsqueeze(-1).expand(-1, -1, 128))
            x = x + projection(linked) * (ref >= 0).unsqueeze(-1)
        x = torch.cat([self.pool.expand(b, -1, -1), x], 1)
        x = x + self.position(torch.arange(length + 1))[None]
        mask = torch.cat([torch.zeros(b, 1, dtype=torch.bool), action_padding], 1)
        encoded = self.decoder(x, memory, tgt_key_padding_mask=mask,
                               memory_key_padding_mask=board_padding)
        return self.q(torch.cat([memory[:, 0], encoded[:, 0]], -1)).squeeze(-1)

    def forward(self, boards, board_padding, actions, action_padding):
        return self.decode(self.encode(boards, board_padding), board_padding, actions, action_padding)

    @torch.inference_mode()
    def candidates(self, board, actions, chunk=64):
        """Encode the board once, regardless of candidate count/chunk size."""
        x, bp = boards_tensor([board])
        memory = self.encode(x, bp)
        scores = []
        for start in range(0, len(actions), chunk):
            a, ap = actions_tensor(actions[start:start + chunk])
            n = len(a)
            scores.append(self.decode(memory.expand(n, -1, -1), bp.expand(n, -1), a, ap))
        return torch.cat(scores)
