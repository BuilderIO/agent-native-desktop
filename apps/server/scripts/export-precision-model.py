#!/usr/bin/env python3
"""Writes the model folder that Desktop bundles for its local follow-up classifier.

The folder is apps/server/precision-model: model.onnx, tokenizer.json and manifest.json.
Python is needed because torch exports the model; none of this ships in the app.

  # Public stand-in (BGE-small with a random head):
  python export-precision-model.py --version NAME --cutoff 0 --out DIR
  # Trained PyTorch state dict (backbone weights plus head.weight and head.bias):
  python export-precision-model.py --version NAME --cutoff X --state-dict trained.pt
  # An 8-bit ONNX file exported elsewhere (needs no packages):
  python export-precision-model.py --version NAME --cutoff X --onnx trained.onnx

Needs: torch transformers onnx onnxruntime huggingface_hub
"""

import argparse
import hashlib
import json
import pathlib
import shutil
import tempfile

BASE_MODEL = "BAAI/bge-small-en-v1.5"
BASE_REVISION = "5c38ec7c405ec4b44b94cc5a9bb96e735b38267a"
MAX_TOKENS = 384
TEMPLATE = "Follow-up: {F}\nRequest: {Q}\nReply: {A}"
DEFAULT_OUT = pathlib.Path(__file__).resolve().parents[1] / "precision-model"


def build_classifier(state_dict, seed):
    import torch
    from transformers import AutoModel

    torch.manual_seed(seed)
    backbone = AutoModel.from_pretrained(
        BASE_MODEL,
        revision=BASE_REVISION,
        attn_implementation="eager",
        add_pooling_layer=False,
    )

    class Classifier(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.backbone = backbone
            self.head = torch.nn.Linear(backbone.config.hidden_size, 1)

        def forward(self, input_ids, attention_mask):
            hidden = self.backbone(
                input_ids=input_ids,
                attention_mask=attention_mask,
                token_type_ids=torch.zeros_like(input_ids),
            ).last_hidden_state
            return self.head(hidden[:, 0]).squeeze(-1)

    model = Classifier()
    if state_dict is not None:
        state = torch.load(state_dict, map_location="cpu", weights_only=True)
        state = dict(state.get("state_dict", state))
        model.head.load_state_dict(
            {"weight": state.pop("head.weight"), "bias": state.pop("head.bias")}
        )
        weights = {}
        for key, value in state.items():
            key = key.removeprefix("backbone.").removeprefix("bert.")
            if not key.startswith("pooler.") and key != "embeddings.position_ids":
                weights[key] = value
        backbone.load_state_dict(weights)
    return model.eval()


def export_onnx(model, path):
    import torch

    ids = torch.tensor([[101, 2023, 2003, 102], [101, 102, 0, 0]], dtype=torch.long)
    mask = torch.tensor([[1, 1, 1, 1], [1, 1, 0, 0]], dtype=torch.long)
    torch.onnx.export(
        model,
        (ids, mask),
        str(path),
        input_names=["input_ids", "attention_mask"],
        output_names=["logit"],
        dynamic_axes={
            "input_ids": {0: "batch", 1: "tokens"},
            "attention_mask": {0: "batch", 1: "tokens"},
            "logit": {0: "batch"},
        },
        opset_version=17,
        dynamo=False,
    )


def quantize(source, target):
    from onnxruntime.quantization import QuantType, quantize_dynamic

    quantize_dynamic(
        str(source),
        str(target),
        weight_type=QuantType.QInt8,
        per_channel=True,
        # Without this, AVX2 chips with no VNNI overflow and score differently.
        reduce_range=True,
    )


def describe(path):
    data = path.read_bytes()
    return {"file": path.name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def write_folder(out, onnx, version, cutoff):
    out.mkdir(parents=True, exist_ok=True)
    if onnx.resolve() != (out / "model.onnx").resolve():
        shutil.copyfile(onnx, out / "model.onnx")
    # BGE's published vocabulary, byte for byte.
    if not (out / "tokenizer.json").exists():
        from huggingface_hub import hf_hub_download

        shutil.copyfile(
            hf_hub_download(BASE_MODEL, "tokenizer.json", revision=BASE_REVISION),
            out / "tokenizer.json",
        )
    manifest = {
        "version": version,
        "cutoff": cutoff,
        "maxTokens": MAX_TOKENS,
        "template": TEMPLATE,
        "followUpChars": 1200,
        "requestChars": 500,
        "replyChars": 600,
        "model": describe(out / "model.onnx"),
        "tokenizer": describe(out / "tokenizer.json"),
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--version", required=True)
    parser.add_argument("--cutoff", required=True, type=float)
    parser.add_argument("--out", type=pathlib.Path, default=DEFAULT_OUT)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--state-dict", type=pathlib.Path)
    source.add_argument("--onnx", type=pathlib.Path)
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()

    with tempfile.TemporaryDirectory() as temporary:
        onnx = args.onnx
        if onnx is None:
            full = pathlib.Path(temporary) / "model.fp32.onnx"
            export_onnx(build_classifier(args.state_dict, args.seed), full)
            onnx = pathlib.Path(temporary) / "model.int8.onnx"
            quantize(full, onnx)
        write_folder(args.out, onnx, args.version, args.cutoff)


if __name__ == "__main__":
    main()
