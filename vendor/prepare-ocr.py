# Offline model preparation. Only large constant weights are compressed.
import argparse
from pathlib import Path
import numpy as np
import onnx
from onnx import numpy_helper, helper


def trim_hand(g):
    # The original head stitches three independently encoded 75-step tiles,
    # discarding six steps on each side of a join. The last one or two tiles
    # may be entirely black padding. Slicing the flattened sequence makes
    # those ranges empty without changing the positions of real ink.
    start = next(i for i, n in enumerate(g.node) if 'vitstr.norm.bias' in n.input)
    head = next(n for n in g.node if 'vitstr.head.bias' in n.input)
    features = g.node[start].output[0]
    del g.node[start+1:]
    node = helper.make_node
    g.node.append(node('Flatten', [features], ['tiles'], axis=2))
    spans = []
    for left, right in [(0, 69), (81, 144), (156, 225)]:
        names = [f'pos{i}' for i in (left, right)]
        for name, i in zip(names, (left, right)):
            g.initializer.append(helper.make_tensor(name, onnx.TensorProto.INT64, [1], [i]))
        spans.append(f'tile{left}')
        g.node.append(node('Slice', ['tiles', *names], [spans[-1]]))
    g.node.append(node('Concat', spans, [head.input[0]], axis=0))
    g.node.append(head)
    g.node.append(node('Unsqueeze', [head.output[0]], [g.output[0].name], axes=[0]))
    used = {i for n in g.node for i in n.input}
    for item in list(g.initializer):
        if item.name not in used:
            g.initializer.remove(item)


parser = argparse.ArgumentParser()
parser.add_argument('--p3', type=Path, metavar='DIR', help='Write only the dual-model weights in a separate directory')
p3 = parser.parse_args().p3
channels = p3 or Path('channels')
if p3 and channels.resolve() == Path('channels').resolve():
    parser.error('Choose a separate P3 output directory')
channels.mkdir(parents=True, exist_ok=True)
sources = ['v6_small/ppocr6_small_det.onnx','v6_small/ppocr6_small_rec.onnx','hand/model.onnx']
if not p3:
    sources.append('v6_medium/ppocr6_medium_rec.onnx')
for src in sources:
    hand = src.startswith('hand/')
    model = onnx.load(src)
    g = model.graph
    if hand:
        trim_hand(g)
    for weight in list(g.initializer):
        if weight.data_type != onnx.TensorProto.FLOAT or len(weight.raw_data) < 10000 or (hand and len(weight.dims)<2):
            continue
        name = weight.name
        w = numpy_helper.to_array(weight)
        # One scale per filter, or per column for the linear layers.
        axes = (1,2,3) if w.ndim == 4 else 1 if name == 'vitstr.head.weight' else 0
        scale = np.maximum(np.max(np.abs(w), axis=axes, keepdims=True) / 127, 1e-12)
        q = np.round(w / scale).astype(np.int8)
        weight.CopyFrom(numpy_helper.from_array(q, name + '.int8'))
        g.initializer.append(numpy_helper.from_array(scale, name + '.scale'))
        g.node.insert(0, helper.make_node('Mul', [name + '.float', name + '.scale'], [name]))
        g.node.insert(0, helper.make_node('Cast', [name + '.int8'], [name + '.float'], to=onnx.TensorProto.FLOAT))
    # The main recognizer also supplies lower-ranked letters for word review.
    # The full 18,710 scores per timestep stay inside WebAssembly.
    if hand or src.endswith('_rec.onnx'):
        probs = g.output.pop().name
        if hand:
            g.node.append(helper.make_node('Softmax', [probs], ['probs'], axis=2))
            probs = 'probs'
        k = 16 if p3 or hand or 'medium' in src else 4
        g.initializer.append(helper.make_tensor('k', onnx.TensorProto.INT64, [1], [k]))
        g.node.append(helper.make_node('TopK', [probs, 'k'], ['scores','ids'], axis=2))
        for name, dtype in [('ids', onnx.TensorProto.INT64), ('scores', onnx.TensorProto.FLOAT)]:
            g.output.append(helper.make_tensor_value_info(name, dtype, [1, None, k] if hand else [None, None, k]))

    onnx.checker.check_model(model)
    onnx.save(model, channels / ('hand.onnx' if hand else Path(src).name))
