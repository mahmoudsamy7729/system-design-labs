# Build context is the lab root (so the shared proto/ folder is reachable).
FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir grpcio==1.68.1 grpcio-tools==1.68.1 asyncpg==0.30.0
COPY proto/catalog.proto ./
# Generate the Python code from the .proto contract (catalog_pb2.py, catalog_pb2_grpc.py).
RUN python -m grpc_tools.protoc -I. --python_out=. --grpc_python_out=. catalog.proto
COPY grpc-api/server.py ./
EXPOSE 50051
CMD ["python", "server.py"]
