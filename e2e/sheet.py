import sys, glob
from PIL import Image
tag, per = sys.argv[1], int(sys.argv[2])
files = sorted(glob.glob(f"shots/{tag}-*.png"))
for i in range(0, len(files), per):
    ims = [Image.open(f).convert("RGB") for f in files[i:i+per]]
    h = max(im.height for im in ims); w = sum(im.width for im in ims) + 12*(len(ims)-1)
    out = Image.new("RGB", (w, h), (255, 0, 255)); x = 0
    for im in ims: out.paste(im, (x, 0)); x += im.width + 12
    out.save(f"shots/sheet-{tag}-{i//per:02d}.jpg", quality=80)
    print(f"sheet-{tag}-{i//per:02d}:", [f.split('/')[-1][len(tag)+1:-4] for f in files[i:i+per]])
