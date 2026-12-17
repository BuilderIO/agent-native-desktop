// Generated pins for ComfyUI: the private-socket and image-size patch for upstream 4cd0211e, and its packages
// resolved from that commit's requirements.txt as macOS 14+ arm64 wheels (PyTorch included).
export const socketPatch = String.raw`--- a/server.py
+++ b/server.py
@@ -1,6 +1,7 @@
 import errno
 import os
 import sys
+import stat
 import asyncio
 import traceback
 import time
@@ -276,6 +277,7 @@
         self.messages = asyncio.Queue()
         self.client_session:Optional[aiohttp.ClientSession] = None
         self.number = 0
+        self.unix_socket_id = None
 
         middlewares = [cache_control, deprecation_warning]
         if args.enable_compress_response_body:
@@ -1560,6 +1562,13 @@
                     "debug info to your bug report.\n"
                     f"{'-' * 80}"
                 )
+        if args.unix_socket is not None:
+            await self.start_unix_socket(runner, args.unix_socket)
+            addresses = []
+            if verbose:
+                logging.info("Listening on Unix socket: {}".format(args.unix_socket))
+            scheme = "http+unix"
+
         for addr in addresses:
             address = addr[0]
             port = addr[1]
@@ -1587,6 +1596,34 @@
         if call_on_start is not None:
             call_on_start(scheme, self.address, self.port)
 
+    async def start_unix_socket(self, runner, path):
+        parent = os.path.dirname(path)
+        if not os.path.isabs(path):
+            raise SystemExit("--unix-socket PATH must be absolute")
+        info = os.lstat(parent)
+        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
+            raise SystemExit("--unix-socket directory must be owned by this user with mode 0700")
+        # asyncio silently replaces an existing socket, which could hijack a live server.
+        if os.path.lexists(path):
+            raise SystemExit("--unix-socket PATH already exists")
+        await web.UnixSite(runner, path).start()
+        created = os.lstat(path)
+        self.unix_socket_id = (created.st_dev, created.st_ino)
+        os.chmod(path, 0o600)
+        self.address = path
+        self.port = None
+
+    def remove_unix_socket(self):
+        if self.unix_socket_id is None:
+            return
+        try:
+            info = os.lstat(args.unix_socket)
+            if (info.st_dev, info.st_ino) == self.unix_socket_id:
+                os.unlink(args.unix_socket)
+        except FileNotFoundError:
+            pass
+        self.unix_socket_id = None
+
     def add_on_prompt_handler(self, handler):
         self.on_prompt_handlers.append(handler)
 
--- a/main.py
+++ b/main.py
@@ -728,6 +728,9 @@
         )
     event_loop, prompt_server, start_all_func = start_comfyui()
     try:
+        if args.unix_socket is not None:
+            # Let a host's SIGTERM reach the cleanup below, like Ctrl-C does.
+            signal.signal(signal.SIGTERM, signal.default_int_handler)
         x = start_all_func()
         if product_tips.tips_enabled(args, os.environ):
             logging.info(product_tips.COMFY_API_STARTUP_TIP)
@@ -738,4 +741,5 @@
         logging.info("\nStopped server")
     finally:
         app.agent_host.stop()
+        prompt_server.remove_unix_socket()
         prompt_server.asset_manager.shutdown()
--- a/comfy/cli_args.py
+++ b/comfy/cli_args.py
@@ -62,6 +62,7 @@
 
 parser.add_argument("--listen", type=str, default="127.0.0.1", metavar="IP", nargs="?", const="0.0.0.0,::", help="Specify the IP address to listen on (default: 127.0.0.1). You can give a list of ip addresses by separating them with a comma like: 127.2.2.2,127.3.3.3 If --listen is provided without an argument, it defaults to 0.0.0.0,:: (listens on all ipv4 and ipv6)")
 parser.add_argument("--port", type=int, default=8188, help="Set the listen port.")
+parser.add_argument("--unix-socket", type=str, metavar="PATH", help="Serve only on this Unix socket instead of TCP (--listen and --port are ignored). PATH must be absolute, not already exist, and sit in a directory owned by this user with mode 0700.")
 parser.add_argument("--tls-keyfile", type=str, help="Path to TLS (SSL) key file. Enables TLS, makes app accessible at https://... requires --tls-certfile to function")
 parser.add_argument("--tls-certfile", type=str, help="Path to TLS (SSL) certificate file. Enables TLS, makes app accessible at https://... requires --tls-keyfile to function")
 parser.add_argument("--enable-cors-header", type=str, default=None, metavar="ORIGIN", nargs="?", const="*", help="Enable CORS (Cross-Origin Resource Sharing) with optional origin or allow all with default '*'.")
@@ -300,6 +301,14 @@
 if args.high_ram:
     args.cache_classic = True
 
+if args.unix_socket is not None:
+    if os.name != "posix":
+        parser.error("--unix-socket requires a POSIX system")
+    if args.tls_keyfile or args.tls_certfile:
+        parser.error("--unix-socket cannot be combined with TLS")
+    if args.auto_launch or args.windows_standalone_build or args.enable_agent:
+        parser.error("--unix-socket cannot be combined with --auto-launch, --windows-standalone-build or --enable-agent (they need a TCP URL)")
+
 if args.windows_standalone_build:
     args.auto_launch = True
     args.enable_assets = True
--- a/nodes.py
+++ b/nodes.py
@@ -53,7 +53,11 @@
 def interrupt_processing(value=True):
     comfy.model_management.interrupt_current_processing(value)
 
-MAX_RESOLUTION=16384
+# The most pixels a side may have. Larger inputs fail validation before anything is allocated.
+MAX_RESOLUTION=4096
+# The most pixels one image batch may hold in total, and a decoded file may hold before Pillow refuses it.
+MAX_PIXELS=MAX_RESOLUTION*MAX_RESOLUTION
+Image.MAX_IMAGE_PIXELS=MAX_PIXELS
 
 class CLIPTextEncode(ComfyNodeABC):
     @classmethod
@@ -2002,6 +2006,8 @@
     CATEGORY = "image"
 
     def generate(self, width, height, batch_size=1, color=0):
+        if width * height * batch_size > MAX_PIXELS:
+            raise ValueError("Image too large: width x height x batch_size can be at most {} pixels, but {} x {} x {} is {}.".format(MAX_PIXELS, width, height, batch_size, width * height * batch_size))
         dtype = comfy.model_management.intermediate_dtype()
         device = comfy.model_management.intermediate_device()
         r = torch.full([batch_size, height, width, 1], ((color >> 16) & 0xFF) / 0xFF, device=device, dtype=dtype)
`;

export const requirementsLock = String.raw`aiohappyeyeballs==2.7.1 \
    --hash=sha256:9243213661e29250eb41368e5daa826fc017156c3b8a11440826b2e3ed376472
aiohttp==3.14.5 \
    --hash=sha256:d079c0a0135c36e7beb6f1c88087c8f108dc5891cdd0b5eafa778421bda70ed2
aiosignal==1.4.0 \
    --hash=sha256:053243f8b92b990551949e63930a839ff0cf0b0ebbe0597b0f3fb19e1a0fe82e
alembic==1.20.1 \
    --hash=sha256:9970712cfb81ea26c8658d378aaa5b8f6ff9146e5bb111d70497c164016cf598
annotated-doc==0.0.7 \
    --hash=sha256:6bc31bbbec6dfaaedc1676dbc11dbda96fe22a2b5c400e9ebad113fec44a9dc6
annotated-types==0.8.0 \
    --hash=sha256:f072f4d804ea359e4eaf198b1af7a8b0943881a87f31bb764f8bf219bb9419e0
anyio==4.16.0 \
    --hash=sha256:c66ae634e0b8228396b801741beb3294326d4b6102f7bba4041c0dfb58c29026
attrs==26.1.0 \
    --hash=sha256:c647aa4a12dfbad9333ca4e71fe62ddc36f4e63b2d260a37a8b83d2f043ac309
av==19.1.0 \
    --hash=sha256:13cc54108dbbc010a15d94692319dd4184ec21cba46616f0517bf589dbdf8143
blake3==1.0.12 \
    --hash=sha256:6e260c7c2757b443df42696c7bf1ad70fa3ae0ea9b50bfbac068d6bb608942ff
certifi==2026.11.20 \
    --hash=sha256:7422df25243767b9877031a2248cb14d09ddac9beee846f4cef3d5c9191d488f
charset-normalizer==3.5.3 \
    --hash=sha256:92bf85ecec3ad6374ae50d870bd1deb34de12bc1158b5fd09036d4c435c6f58c
click==8.5.1 \
    --hash=sha256:8bb5376d2006950386f8c6427613334a2acadc5f559cb80e638d00b4df957e37
comfy-aimdo==0.6.2 \
    --hash=sha256:7b513031392b0d94d3f7802d7fb1154b8444db84bbe895801fd40a025ccac7d5
comfy-angle==0.1.1 \
    --hash=sha256:c0af17e17070cf7af5dbd66c51a1b6cca2820c8611e487e7bd398006a1447124
comfy-kitchen==0.2.44 \
    --hash=sha256:5adc42efbd287d8009cc90467a63d6a0ab359554b7c8f5f8274e95b066de9820
comfyui-embedded-docs==0.5.20 \
    --hash=sha256:b1fbcb84144874aeb69253f5d0e2e2d5aa15f999c6808f5ae7bd0c11d2c70436
comfyui-frontend-package==1.61.21 \
    --hash=sha256:1f5da5e18e4786fb09af453ea9224981744943834eb8ab42281ee7df81fccd2c
comfyui-workflow-templates==0.11.138 \
    --hash=sha256:80329bdfc84efacd6bd7e9888d0bd7a7b2d3f0574ed09312b92248605370dab4
comfyui-workflow-templates-core==0.3.427 \
    --hash=sha256:8482a4d32a42e12705ca65417be58bc25935eb675c2b4986b8c78a6f99662d9c
comfyui-workflow-templates-json==0.1.162 \
    --hash=sha256:8370c4c0ed592d9f0717787d4ab4777d9ae898f9688be33138c0d8044fa56f68
comfyui-workflow-templates-media-api==0.3.84 \
    --hash=sha256:c2d6a5999ac39e4f37f47ae231c92557defe5addb2cc6ab5c11410b4d5a2910a
comfyui-workflow-templates-media-assets-01==0.1.48 \
    --hash=sha256:7733ed12867e95e6b8b39be20bcc73579c28e97e5a44086ffb977cc2c1c78c43
comfyui-workflow-templates-media-assets-02==0.1.36 \
    --hash=sha256:2ddacdd76e2adec35c0a5c3b4aa009e827bd6892b2f3e8a61d28e2a9874f08c8
comfyui-workflow-templates-media-assets-03==0.1.18 \
    --hash=sha256:3e03015b6fb5512e89e1b48a74b0ab781747212e5eda9bbb4fd3591f36ee4f5c
comfyui-workflow-templates-media-image==0.3.160 \
    --hash=sha256:d4a5c5541c7088f6adb1c7da41f5d7c1c14a037eda6a61cd8b4b76c251faaa93
comfyui-workflow-templates-media-other==0.3.229 \
    --hash=sha256:ce3d98fa9d84b914c335fe5c9bc903cfefbe1932b1bc3cb6baef7f371b4bd435
comfyui-workflow-templates-media-video==0.3.101 \
    --hash=sha256:6270fd61c8c3931b6f0031abac7d4c90ced624de6c7918bff85b89e6c3d7493c
einops==0.8.2 \
    --hash=sha256:54058201ac7087911181bfec4af6091bb59380360f069276601256a76af08193
filelock==4.6.1 \
    --hash=sha256:0f1ee9110f1af1516e3261b747b6b0e37329f441130399837c305e1d1344a091
frozenlist==1.8.0 \
    --hash=sha256:f833670942247a14eafbb675458b4e61c82e002a148f49e68257b79296e865c4
fsspec==2026.9.0 \
    --hash=sha256:8dd6e646e99ea382bd85f97a45e6b526a442d79423a7dc673f1e2756d05fcb5f
h11==0.16.0 \
    --hash=sha256:63cf8bbe7522de3bf65932fda1d9c2772064ffb3dae62d55932da54b31cb6c86
hf-xet==1.8.2 \
    --hash=sha256:64917f32e5e92494afec745d5cdaddf0cd9a3dbb7939eeb1b223c5a5e108457e
httpcore2==2.18.1 \
    --hash=sha256:7efa2a2bb6ee1c499859276252e65083b7ac434f9781a96c9a6d7178b9eec252
httpx2==2.18.1 \
    --hash=sha256:72412b3d2491b60287ed0d261b197e3b1b884212a2054925cc486a8f3d878372
huggingface-hub==2.7.0 \
    --hash=sha256:25ba03433b07d6283d9e2e44dec70dc81995018c2800d72653dcb2ec2a2f8ad6
idna==3.22 \
    --hash=sha256:31a31af1332d71003834bba75d6ace36b5c68932a27e803d745d3fb0e78988e4
jinja2==3.1.6 \
    --hash=sha256:85ece4451f492d0c13c5dd7c13a64681a86afae63a5f347908daf103ce6d2f67
kernels==0.19.3 \
    --hash=sha256:8f2bcbc0bae608f8b768fbccf95c5ecdb083c13fc5146a83d3df6f2a08048b38
kornia==0.9.2 \
    --hash=sha256:3b0340c196106fbdd4cbcd2186abe02e4f16c76c2b5e1a3c5e219c849fdd18db
kornia-rs==0.2.0 \
    --hash=sha256:0e17d8c61836e67c9b5d3ca3227a68c06e52c72e737637795177bb0ca4c33031
mako==1.4.3 \
    --hash=sha256:723296007c870bfd6b3f0c3230dba7198096e5269297ebf5e4eff9e7ffa39d4f
markdown-it-py==4.4.0 \
    --hash=sha256:54aabf22be5c222fb6267aa11bed4c616658c7cee1ba0dc9bd87a1e3258395ad
markupsafe==3.0.4 \
    --hash=sha256:0930db9bdc62d22944e10b066448bb65dc9abe9112880c7cab8da54db4284d5f
mdurl==0.1.2 \
    --hash=sha256:84008a41e51615a49fc9966191ff91509e3c40b939176e643fd50a5c2196b8f8
mpmath==1.3.0 \
    --hash=sha256:a0b2b9fe80bbcd81a6647ff13108738cfb482d481d826cc0e02f5b35e5c88d2c
multidict==7.3.0 \
    --hash=sha256:9e257e193b5fbea8935d424ee6cf514c13c86c3e4781409438f8ab639e02f2bc
networkx==3.7 \
    --hash=sha256:e3fd2c13a7814cee3746340d8d7f8598a67f16a58bf47fb7f8793fab6efca1b0
numpy==2.5.5 \
    --hash=sha256:a3856a97e48ed8371c680fb04120b99fbcc29f2076ebe6dc3deb34f77947c5ca
packaging==26.4 \
    --hash=sha256:81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2
pillow==13.0.0 \
    --hash=sha256:fc481f742ccda20e9ed760b8f978dff50f2a4e9bc253ac167fb0a05b0783ef52
propcache==0.5.4 \
    --hash=sha256:87a3caecf8095e48dc72f84bfa42e23a848cf410cc9cc13031fba4869b706a21
psutil==7.2.2 \
    --hash=sha256:1a7b04c10f32cc88ab39cbf606e117fd74721c831c98a27dc04578deb0c16979
pydantic==2.14.4 \
    --hash=sha256:653a2ad9f6d8858529c77c72717d0ea991d6c6837fe683246b2f4b2bbfc3fadc
pydantic-core==2.50.5 \
    --hash=sha256:a9bcf23628860d5a90cacdc188ee3b7d0547a38eb985214f03e7002a6ca0e558
pydantic-settings==2.16.4 \
    --hash=sha256:4847e7bee4579e8cc3c74beb22e462807270811e6aaadb4d07271a481e9daa75
pygments==2.21.0 \
    --hash=sha256:2363c69b61c4a97c838da3b130dcd6468f4848992b21a82f2a63ec34377137d9
pyopengl==4.0.0 \
    --hash=sha256:0defe8fb3b230d6e29e19c0527825d2a49bef2837be0c5a0b41885e14b05624f
python-dotenv==1.2.4 \
    --hash=sha256:42269a8a5b3fd54ffa6f3d84b18abed50064717576b4ecf03dc4a55d8aa04fdc
pyyaml==6.0.5 \
    --hash=sha256:33484b3c959ab405a3b120f664b0d8eb6aeae302b4e3fe3eab0e558d9eac7b5c
regex==2026.12.10 \
    --hash=sha256:a1a22e5105fe789e4046465a19eabbc1e78b6ee1a8ee9bf9fd92bbd59ab85ef9
requests==2.34.2 \
    --hash=sha256:2a0d60c172f83ac6ab31e4554906c0f3b3588d37b5cb939b1c061f4907e278e0
rich==15.0.0 \
    --hash=sha256:33bd4ef74232fb73fe9279a257718407f169c09b78a87ad3d296f548e27de0bb
safetensors==0.8.0 \
    --hash=sha256:c80201d22cbf405b80647a60ada77bba06c8fba2da2743ba1e89cdcc39a81f25
scipy==1.18.1 \
    --hash=sha256:7bbf207c4453ce1ad2e00b17313852b33310b83090c2311bdaf97f93c0380d12
sentencepiece==0.2.3 \
    --hash=sha256:9b39b16b889c9d3be4f00f1a0a4283ee81ad8af745d48023e5ab18c724019c08
setuptools==84.2.1 \
    --hash=sha256:ca140b45d5325a9478f880e351484f62fef15f336462e449ca0c03c873d589c2
shellingham==1.5.4 \
    --hash=sha256:7ecfff8f2fd72616f7481040475a65b2bf8af90a56c89140852d1120324e8686
simpleeval==1.0.8 \
    --hash=sha256:c9c4ff42879ebf0c05f6562cb81031869948916be343bcc950b81fcc081fe9ce
spandrel==0.4.2 \
    --hash=sha256:6c93e3ecbeb0e548fd2df45a605472b34c1614287c56b51bb33cdef7ae5235b5
sqlalchemy==2.1.10 \
    --hash=sha256:6db111e4c7493793a60293b8cb13040837f04a64d474b72d1f29d17712f4e5b9
sympy==1.14.0 \
    --hash=sha256:e091cc3e99d2141a0ba2847328f5479b05d94a6635cb96148ccb3f34671bd8f5
tokenizers==0.23.3 \
    --hash=sha256:68649e97d5b43c44c031d8d848874a6eecae8f8fe40ea989aa777a5a83aca716
tomlkit==0.15.3 \
    --hash=sha256:a83ce6de3b648e68dd9b50aabadad749ba823eb58b1d026f3c0a283c4767a9c1
torch==2.15.0 \
    --hash=sha256:593e5fd0c204284890d1c3dff643be34e549e1d24523e13402510f960d4da438
torchsde==0.2.6 \
    --hash=sha256:19bf7ff02eec7e8e46ba1cdb4aa0f9db1c51d492524a16975234b467f7fc463b
torchvision==0.29.2 \
    --hash=sha256:d412494ff011f24c884a3cffd33eba1cb45a0299d4e26c1e175113f9d3b3ebc7
tqdm==4.70.2 \
    --hash=sha256:5420da0446299e28e4ffacbf567e78f76c304202c830ce2d8333284137ec592e
trampoline==0.1.2 \
    --hash=sha256:36cc9a4ff9811843d177fc0e0740efbd7da39eadfe6e50c9e2937cbc06d899d9
transformers==5.27.1 \
    --hash=sha256:fa82934c056b7cbec8f5db14b2a9ed6ea80ca9e61594f35e434ce208ed5f3ca8
truststore==0.10.5 \
    --hash=sha256:9aaaedaefaf06d8b206278cf8b5012bc897f485a874503501e12d776df78951c
typer==0.29.4 \
    --hash=sha256:263ada9e3ccb6a12d5d40daaf0d1e7410d8fc34d1db6866fe75b3aecccb5e2de
typing-extensions==4.16.0 \
    --hash=sha256:481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8
typing-inspection==0.4.5 \
    --hash=sha256:bc210535442b39e1bf2805e0c7a17dfd6a4ace760c84c7f7d16245d23a6b1c39
urllib3==2.8.1 \
    --hash=sha256:12e17a1ecf5a4b92c85b50e43c624b039033bf0ffadb98f77cd8e53fa57b0435
yarl==1.25.1 \
    --hash=sha256:e029648f9c951db30e98a7d7ec90835db88ec4b32820efe2a9bdc2287e032eb6
`;
