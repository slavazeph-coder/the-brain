import os
exec(compile(open(os.path.join(os.getcwd(),'props.py')).read(),'props.py','exec'))
for name in sys.argv[sys.argv.index('--')+1:]:
    reset()
    globals()[name]()
    scene.render.filepath=os.path.join(P,name+'.png')
    bpy.ops.render.render(write_still=True)
