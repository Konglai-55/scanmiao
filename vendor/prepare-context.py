"""Make the compact local mask predictor for Chinese OCR (Python 3, numpy 2, onnx 1.17, onnxruntime).
Run this file from the OCR build directory with these two HFL files:
https://huggingface.co/hfl/chinese-electra-180g-small-generator/tree/1eaae8e9a46729e458014614eedd62b1de383d48
pytorch_model.bin and vocab.txt (Apache 2.0). The checkpoint has shared input and
output embeddings, one attention head, and no padding in this application.
"""
import hashlib
import io
import pickle
from collections import OrderedDict
from pathlib import Path

import numpy as np


# Decode only this verified, legacy CPU state dictionary without installing torch.
class StateReader(pickle.Unpickler):
    def find_class(self, module, name):
        return {
            ('collections', 'OrderedDict'): OrderedDict,
            ('torch', 'FloatStorage'): '<f4',
            ('torch', 'LongStorage'): '<i8',
            ('torch._utils', '_rebuild_tensor_v2'): lambda key, off, shape, stride, *_: (key, off, shape, stride),
        }[(module, name)]

    def persistent_load(self, ref):
        kind, dtype, key, location, size, view = ref
        if kind != 'storage' or location != 'cpu' or view is not None:
            raise ValueError('Expected plain tensor storage')
        self.sizes[key] = (dtype, size)
        return key


def checkpoint():
    data = Path('pytorch_model.bin').read_bytes()
    if hashlib.sha256(data).hexdigest() != 'fe1085bbe978523d2652bbbadf4a0c839c5b153123e7014e02e7d32e916569e0':
        raise ValueError('Unexpected checkpoint')
    if hashlib.sha256(Path('vocab.txt').read_bytes()).hexdigest() != '45bbac6b341c319adc98a532532882e91a9cefc0329aa57bac9ae761c27b291c':
        raise ValueError('Unexpected vocabulary')
    f = io.BytesIO(data)
    for _ in range(3):
        StateReader(f).load()
    reader = StateReader(f)
    reader.sizes = {}
    index = reader.load()
    storage = {}
    for key in StateReader(f).load():
        dtype, n = reader.sizes[key]
        if int.from_bytes(f.read(8), 'little') != n:
            raise ValueError('Bad tensor length')
        storage[key] = np.frombuffer(f.read(n * np.dtype(dtype).itemsize), dtype=dtype)
    # The checkpoint's dense weights are column-major views, unlike its embeddings.
    return {name: storage[key][off:].reshape(shape, order='F' if stride[0] == 1 else 'C')
            for name, (key, off, shape, stride) in index.items()}

def build():
    import onnx
    from onnx import TensorProto as T, helper, numpy_helper
    weights = checkpoint()
    nodes, tensors = [], []

    def const(value):
        key = 'c' + str(len(tensors))
        tensors.append(numpy_helper.from_array(np.asarray(value), key))
        return key

    def op(kind, *args, **attrs):
        key = 'y' + str(len(nodes))
        nodes.append(helper.make_node(kind, args, [key], **attrs))
        return key

    def matrix(value):
        scale = np.maximum(abs(value).max(axis=1, keepdims=True) / 127, np.float32(1e-12))
        q = np.rint(value / scale).astype(np.int8)
        return op('Mul', op('Cast', const(q), to=T.FLOAT), const(scale))

    def dense(x, prefix):
        w = matrix(weights[prefix+'.weight'])
        return op('Gemm', x, w, const(weights[prefix+'.bias']), transB=1)

    def norm(x, prefix):
        return op('LayerNormalization', x, const(weights[prefix+'.weight']),
                  const(weights[prefix+'.bias']), epsilon=1e-12)

    def gelu(x):
        z = op('Erf', op('Mul', x, const(np.float32(2**-.5))))
        return op('Mul', x, op('Add', half, op('Mul', z, half)))

    half = const(np.float32(.5))
    scale = const(np.float32(1/8))
    emb = 'electra.embeddings.'
    assert np.array_equal(weights[emb+'word_embeddings.weight'], weights['generator_lm_head.weight'])
    table = matrix(weights[emb+'word_embeddings.weight'])
    ids = op('Squeeze', 'input_ids', const(np.array([0], dtype=np.int64)))
    limit = op('Size', ids)
    positions = op('Range', const(np.int64(0)), limit, const(np.int64(1)))
    pos = weights[emb+'position_embeddings.weight'] + weights[emb+'token_type_embeddings.weight'][0]
    x = op('Add', op('Gather', table, ids), op('Gather', matrix(pos), positions))
    x = dense(norm(x, emb+'LayerNorm'), 'electra.embeddings_project')
    for i in range(12):
        layer = f'electra.encoder.layer.{i}.'
        att = layer+'attention.'
        q, k, v = [dense(x, att+'self.'+name) for name in ('query', 'key', 'value')]
        logits = op('Gemm', q, k, transB=1)
        attention = op('Softmax', op('Mul', logits, scale))
        h = dense(op('MatMul', attention, v), att+'output.dense')
        x = norm(op('Add', h, x), att+'output.LayerNorm')
        h = dense(gelu(dense(x, layer+'intermediate.dense')), layer+'output.dense')
        x = norm(op('Add', h, x), layer+'output.LayerNorm')

    # Materialize the vocabulary logits for only the queried character.
    x = op('Gather', x, 'mask_index')
    x = norm(gelu(dense(x, 'generator_predictions.dense')), 'generator_predictions.LayerNorm')
    op('Gemm', x, table, const(weights['generator_lm_head.bias']), transB=1)
    nodes[-1].output[0] = 'logits'
    info = helper.make_tensor_value_info
    inputs = [info('input_ids', T.INT32, [1, 'seq']), info('mask_index', T.INT32, [1])]
    graph = helper.make_graph(nodes, 'HFL Chinese ELECTRA, int8, single mask', inputs,
                              [info('logits', T.FLOAT, [1, 21128])], tensors)
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 17)], ir_version=9)
    onnx.checker.check_model(model)
    import onnxruntime as ort
    session = ort.InferenceSession(model.SerializeToString(), providers=['CPUExecutionProvider'])
    # U+2028 occurs inside two valid tokens. splitlines() would shift most IDs.
    vocab = Path('vocab.txt').read_text(encoding='utf8').rstrip('\n').split('\n')
    if len(vocab) != 21128 or vocab[704] != '中':
        raise ValueError('Check vocabulary offsets')
    for phrase in ('中国的首都是北京', '文档扫描和文字识别'):
        ids = [101, *(vocab.index(c) for c in phrase[:-1]), 103, vocab.index('。'), 102]
        logits, = session.run(None, {'input_ids': np.array([ids], np.int32),
                                     'mask_index': np.array([ids.index(103)], np.int32)})
        if vocab[logits.argmax()] != phrase[-1]:
            raise ValueError('Unexpected masked prediction for ' + phrase)
    onnx.save(model, 'generator.onnx')


if __name__ == '__main__':
    build()
