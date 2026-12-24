#!/usr/bin/env python3
"""Writes the model folder that Desktop bundles for its local follow-up classifier.

The folder is apps/server/precision-model: model.ort, tokenizer.json and manifest.json.
Python is needed because torch exports the model; none of this ships in the app.

  # Untrained stand-in with the same shape, size and speed:
  python export-precision-model.py --version NAME --cutoff 1000000 --out DIR
  # Trained PyTorch state dict (keys start with net. or head.):
  python export-precision-model.py --version NAME --cutoff X --state-dict trained.pt
  # A finished .ort file made elsewhere:
  python export-precision-model.py --version NAME --cutoff X --ort trained.ort

Needs: torch transformers onnx onnxruntime onnx-ir huggingface_hub
"""

import argparse
import hashlib
import json
import pathlib
import shutil
import tempfile

BASE_MODEL = "cross-encoder/nli-deberta-v3-base"
BASE_REVISION = "6c749ce3425cd33b46d187e45b92bbf96ee12ec7"
# Only the start of the public word list, which is ordered by frequency. The rest is 3/4 of the file.
PIECES = 32_000
DEFAULT_OUT = pathlib.Path(__file__).resolve().parents[1] / "precision-model"


def build_classifier(state_dict, seed):
    import torch
    from transformers import AutoConfig, AutoModel

    torch.manual_seed(seed)
    config = AutoConfig.from_pretrained(BASE_MODEL, revision=BASE_REVISION)
    config.vocab_size = PIECES

    class Classifier(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.net = AutoModel.from_config(config, attn_implementation="eager")
            self.head = torch.nn.Linear(config.hidden_size, 1)

        def forward(self, input_ids, attention_mask):
            hidden = self.net(
                input_ids=input_ids,
                attention_mask=attention_mask,
                token_type_ids=torch.zeros_like(input_ids),
            ).last_hidden_state
            return self.head(hidden[:, 0]).squeeze(-1)

    model = Classifier().float()
    if state_dict is not None:
        state = torch.load(state_dict, map_location="cpu", weights_only=True)
        model.load_state_dict({key: value.float() for key, value in state.items()})
    return model.eval()


def export_onnx(model, path):
    import torch

    ones = torch.ones(2, 16, dtype=torch.long)
    torch.onnx.export(
        model,
        (ones, ones),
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


def share_weights(graph):
    """The export copies each query and key weight, once for words and once for positions."""
    weights = {weight.name for weight in graph.initializer}
    copies = {
        node.output[0]: node.input[0]
        for node in graph.node
        if node.op_type == "Identity" and node.input[0] in weights
    }
    kept = [node for node in graph.node if node.output[0] not in copies]
    for node in kept:
        for index, name in enumerate(node.input):
            while name in copies:
                name = copies[name]
            node.input[index] = name
    del graph.node[:]
    graph.node.extend(kept)


def shorten_indexes(graph):
    """Position lookups need 4-byte indexes, not 8. This halves the working memory."""
    from onnx import TensorProto, helper

    producers = {output: node for node in graph.node for output in node.output}
    casts = {}
    for node in graph.node:
        expand = producers.get(node.input[1]) if node.op_type == "GatherElements" else None
        if expand is not None and expand.op_type == "Expand":
            source = expand.input[0]
            casts[expand.output[0]] = helper.make_node(
                "Cast", [source], [source + "_int32"], to=TensorProto.INT32
            )
    nodes, added = [], set()
    for node in graph.node:
        cast = casts.get(node.output[0])
        if cast is not None:
            if cast.output[0] not in added:
                added.add(cast.output[0])
                nodes.append(cast)
            node.input[0] = cast.output[0]
        nodes.append(node)
    del graph.node[:]
    graph.node.extend(nodes)


def pack_word_table(graph):
    """Stores the word table in 4 bits, one scale per 32 values, two values to a byte.

    It is unpacked with plain operations because the .ort format has no 4-bit type.
    """
    import numpy
    from onnx import TensorProto, helper, numpy_helper

    weights = {weight.name: weight for weight in graph.initializer}
    nodes = []
    for node in graph.node:
        table = weights.get(node.input[0]) if node.op_type == "Gather" else None
        if table is None or len(table.dims) != 2 or table.dims[0] != PIECES:
            nodes.append(node)
            continue
        rows, width = table.dims
        blocks = numpy_helper.to_array(table).astype(numpy.float32).reshape(rows, width // 32, 32)
        scales = numpy.maximum(numpy.abs(blocks).max(-1, keepdims=True), 1e-9) / 7
        values = (numpy.round(blocks / scales) + 8).astype(numpy.uint8).reshape(rows, width)
        out, ids = node.output[0], node.input[1]

        def constant(name, value, kind, out=out):
            graph.initializer.append(numpy_helper.from_array(numpy.array(value, kind), out + name))

        constant("_packed", values[:, ::2] | (values[:, 1::2] << 4), numpy.uint8)
        constant("_scales", scales[:, :, 0], numpy.float32)
        constant("_16", 16, numpy.float32)
        constant("_8", 8, numpy.float32)
        constant("_last", [-1], numpy.int64)
        constant("_blocks", [0, 0, width // 32, 32], numpy.int64)
        constant("_flat", [0, 0, width], numpy.int64)
        graph.initializer.remove(table)

        def step(operation, inputs, output, out=out, **options):
            names = [name if name == ids else out + name for name in inputs]
            nodes.append(helper.make_node(operation, names, [out + output], **options))

        step("Gather", ["_packed", ids], "_bytes", axis=0)
        step("Cast", ["_bytes"], "_float", to=TensorProto.FLOAT)
        step("Div", ["_float", "_16"], "_shifted")
        step("Floor", ["_shifted"], "_high")
        step("Mul", ["_high", "_16"], "_high16")
        step("Sub", ["_float", "_high16"], "_low")
        step("Unsqueeze", ["_low", "_last"], "_low1")
        step("Unsqueeze", ["_high", "_last"], "_high1")
        step("Concat", ["_low1", "_high1"], "_pairs", axis=-1)
        step("Reshape", ["_pairs", "_blocks"], "_offset")
        step("Sub", ["_offset", "_8"], "_values")
        step("Gather", ["_scales", ids], "_scale", axis=0)
        step("Unsqueeze", ["_scale", "_last"], "_scale1")
        step("Mul", ["_values", "_scale1"], "_scaled")
        step("Reshape", ["_scaled", "_flat"], "")
    del graph.node[:]
    graph.node.extend(nodes)


def compress(source, target):
    """4-bit weights in blocks of 32, saved as the runtime's own .ort format."""
    import onnx
    import onnxruntime
    from onnxruntime.quantization.matmul_nbits_quantizer import (
        DefaultWeightOnlyQuantConfig,
        MatMulNBitsQuantizer,
    )

    model = onnx.load(source)
    share_weights(model.graph)
    shorten_indexes(model.graph)
    pack_word_table(model.graph)
    config = DefaultWeightOnlyQuantConfig(
        block_size=32, is_symmetric=True, accuracy_level=4, bits=4
    )
    quantizer = MatMulNBitsQuantizer(model, algo_config=config)
    quantizer.process()
    model = quantizer.model.model
    # A shared weight is listed once for each use, and the originals stay behind.
    used = {name for node in model.graph.node for name in node.input}
    weights = {weight.name: weight for weight in model.graph.initializer if weight.name in used}
    del model.graph.initializer[:]
    model.graph.initializer.extend(weights.values())

    options = onnxruntime.SessionOptions()
    options.graph_optimization_level = onnxruntime.GraphOptimizationLevel.ORT_ENABLE_EXTENDED
    options.optimized_model_filepath = str(target)
    options.add_session_config_entry("session.save_model_format", "ORT")
    onnxruntime.InferenceSession(
        model.SerializeToString(),
        options,
        providers=["CPUExecutionProvider"],
        # Otherwise the word table is unpacked again before saving.
        disabled_optimizers=["ConstantFolding"],
    )


def write_tokenizer(path):
    """The published word list, cut to the pieces the model keeps."""
    from huggingface_hub import hf_hub_download

    source = hf_hub_download(BASE_MODEL, "tokenizer.json", revision=BASE_REVISION)
    tokenizer = json.loads(pathlib.Path(source).read_text())
    tokenizer["model"]["vocab"] = tokenizer["model"]["vocab"][:PIECES]
    tokenizer["added_tokens"] = [
        token for token in tokenizer["added_tokens"] if token["id"] < PIECES
    ]
    path.write_text(json.dumps(tokenizer, ensure_ascii=False, separators=(",", ":")))


def describe(path):
    data = path.read_bytes()
    return {"file": path.name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def write_folder(out, ort, version, cutoff):
    out.mkdir(parents=True, exist_ok=True)
    if ort.resolve() != (out / "model.ort").resolve():
        shutil.copyfile(ort, out / "model.ort")
    if not (out / "tokenizer.json").exists():
        write_tokenizer(out / "tokenizer.json")
    manifest = {
        "version": version,
        "cutoff": cutoff,
        "maxTokens": 320,
        "followUpTokens": 160,
        "requestTokens": 56,
        "followUpChars": 1200,
        "requestChars": 500,
        "replyChars": 600,
        "model": describe(out / "model.ort"),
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
    source.add_argument("--ort", type=pathlib.Path)
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()

    with tempfile.TemporaryDirectory() as temporary:
        ort = args.ort
        if ort is None:
            full = pathlib.Path(temporary) / "model.onnx"
            export_onnx(build_classifier(args.state_dict, args.seed), full)
            ort = pathlib.Path(temporary) / "model.ort"
            compress(full, ort)
        write_folder(args.out, ort, args.version, args.cutoff)


if __name__ == "__main__":
    main()
