"""Store PP-OCRv6 weights as int8 and expand them to float32 in the ONNX graph."""

from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

INPUT = Path(__file__).resolve().parents[1] / "out" / "ocr" / "input"


def pack(source: Path, target: Path) -> None:
    model = onnx.load(source)
    graph = model.graph
    # Conv uses OIHW, MatMul uses IO. The two exports have different opsets.
    channels = {
        node.input[1]: 0 if node.op_type == "Conv" else 1
        for node in graph.node
        if node.op_type in ("Conv", "MatMul")
    }
    expand = []
    for weight in list(graph.initializer):
        name = weight.name
        if name not in channels:
            continue
        values = numpy_helper.to_array(weight)
        axes = tuple(i for i in range(values.ndim) if i != channels[name])
        scale = np.max(np.abs(values), axis=axes, keepdims=True) / 127
        scale[scale == 0] = 1
        codes = np.rint(values / scale).astype(np.int8)
        graph.initializer.remove(weight)
        graph.initializer.extend(
            [
                numpy_helper.from_array(codes, name + ".i8"),
                numpy_helper.from_array(scale, name + ".scale"),
            ]
        )
        expand.extend(
            [
                helper.make_node(
                    "Cast", [name + ".i8"], [name + ".fp"], to=TensorProto.FLOAT
                ),
                helper.make_node("Mul", [name + ".fp", name + ".scale"], [name]),
            ]
        )
    expand.extend(graph.node)
    graph.ClearField("node")
    graph.node.extend(expand)
    onnx.checker.check_model(model)
    onnx.save(model, target)
    print(source.name, source.stat().st_size, "->", target.stat().st_size)


if __name__ == "__main__":
    for name in ("det", "small"):
        pack(INPUT / f"{name}.onnx", INPUT / f"{name}8.onnx")
