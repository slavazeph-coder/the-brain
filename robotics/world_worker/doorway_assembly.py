"""Build a separate, unapproved IFC wall-and-opening candidate from an evidenced split host.

python -m robotics.world_worker.doorway_assembly --case CASE --run RUN --build BUILD --out NEW_DIR

For SLAMer video, --recover-tracks can add five-view triangulations before a second check.
Produces a review-only IFC containing exactly one candidate wall and one semantic
void. Coordinates are in the source scene frame. Keep the two existing flanks in
the original model until a reviewer decides whether to replace them. Never append
this subset on top of those flanks. No change is made to the source IFC or map.
"""
import argparse
import itertools
import math
from pathlib import Path
import tempfile

import numpy as np

from ..scene_compiler.nav2_export import _publish_directory
from . import doorway_proposal, reconstruction_comparison as rc

CELL = .20
FACE_BAND = .04
MIN_HITS = 2
FLANK_STRIP = .40
TRIM = .05


def support(x, y, normal, x0, x1, y0, y1, *, depth_limit=FACE_BAND):
    """Each independent plane patch records both axes and the sparsest coverage cell."""
    if x1 <= x0 or y1 <= y0:
        raise ValueError('Candidate support region has no area.')
    cols, rows = math.ceil((x1-x0)/CELL), math.ceil((y1-y0)/CELL)
    if cols*rows > 10_000:
        raise ValueError('Candidate support region exceeds the local doorway limit.')
    mask = (np.abs(normal)<=depth_limit)&(x>=x0)&(x<x1)&(y>=y0)&(y<y1)
    grid, _, _ = np.histogram2d(y[mask],x[mask],bins=(rows,cols),range=((y0,y1),(x0,x1)))
    return {'points':int(mask.sum()),'rows':rows,'columns':cols,'minPointsPerCell':int(grid.min()),
            'cellsWithTwoReturns':int((grid>=MIN_HITS).sum()),'cells':int(grid.size)}


def candidate(points, walls, jamb_hosts, cloud_points, floor_y):
    """Return a bounded local replacement candidate, or the reason for abstaining."""
    if (len(jamb_hosts)!=2 or any(len(h)!=1 for h in jamb_hosts) or jamb_hosts[0]==jamb_hosts[1]):
        return {'status':'ambiguous-wall-pair'}
    names=[h[0] for h in jamb_hosts]
    by_name={w['name']:w for w in walls}
    pair=[by_name[name] for name in names]
    points=np.asarray(points,dtype=float)
    if points.shape!=(4,3) or not np.isfinite(points).all():
        return {'status':'insufficient-landmarks'}
    a,b=points[:2]
    bottom,top=sorted(points[2:],key=lambda p:p[1])
    yaw=np.radians([w.get('yaw_degrees',0) for w in pair])
    dirs=np.column_stack((np.cos(yaw),np.zeros(2),np.sin(yaw)))
    along=dirs[0].copy()
    if (b-a)@along<0:
        along=-along
    normal=np.array([-along[2],0,along[0]])
    anchors=np.asarray([w['centre'] for w in pair])
    sizes=np.asarray([w['size'] for w in pair])
    footing=anchors[:,1]-sizes[:,1]/2
    crown=anchors[:,1]+sizes[:,1]/2
    plane=anchors@normal
    ends=np.stack([anchors-dirs*sizes[:,0,None]/2, anchors+dirs*sizes[:,0,None]/2],axis=1)
    if (abs(dirs[1]@along)<math.cos(math.radians(2))
            or np.max(abs(ends@normal-plane.mean()))>.035 or np.ptp(footing)>.03 or np.ptp(crown)>.03
            or np.ptp(sizes[:,2])>.02 or abs(footing.mean()-floor_y)>.06):
        return {'status':'incompatible-flanks'}
    left,right=float(a@along),float(b@along)
    depth=sizes[:,2].mean()
    lower,upper=footing.mean(),crown.mean()
    ends=np.sort(ends@along,axis=1)
    if (abs(ends[0,1]-left)>.12 or abs(ends[1,0]-right)>.12 or
            ends[0,0]>left-FLANK_STRIP or ends[1,1]<right+FLANK_STRIP):
        return {'status':'flanks-do-not-bound-jambs'}
    sill_fit = doorway_proposal.fit_sill(bottom[1], lower, floor_y)
    if (sill_fit is None or (sill_fit['appliedOffsetMeters'] > 0
            and np.max(np.abs(footing - floor_y)) > doorway_proposal.MAX_SILL_SNAP_M)):
        return {'status': 'unsupported-opening-extents'}
    fitted_bottom = sill_fit['fittedY']
    if (not .25<=right-left<=3. or not .5<=top[1]-bottom[1]<=4.
            or fitted_bottom-lower>.06
            or upper-top[1]<.20 or np.ptp(points@normal)>.06):
        return {'status':'unsupported-opening-extents'}
    origin=(a+b)/2
    # This facing plane follows the measured jambs and soffit. A small roll or pitch
    # in a camera cloud must not make real supporting returns miss the face band.
    horizontal=(b-a)/np.linalg.norm(b-a)
    vertical=top-bottom
    vertical-=horizontal*(vertical@horizontal)
    vertical/=np.linalg.norm(vertical)
    facing=np.cross(horizontal,vertical)
    if abs(facing@normal)<math.cos(math.radians(5)):
        return {'status':'landmarks-off-wall-plane'}
    xyz=np.asarray(cloud_points,dtype=float)[:,:3]
    # Coincident reconstruction vertices cannot supply a second spatial sample.
    _, first=np.unique(np.rint(xyz/.01).astype('int64'),axis=0,return_index=True)
    coord=xyz[first]-origin
    x,y,n=coord@horizontal,coord@vertical,coord@facing
    l,r=(a-origin)@horizontal,(b-origin)@horizontal
    sill,head=(bottom-origin)@vertical,(top-origin)@vertical
    ceiling=min((end-origin)@vertical for w in pair for end in [
        np.array(w['centre'])+np.array([0,w['size'][1]/2,0])])-TRIM
    if ceiling-head<.15 or head-sill<=.24:
        return {'status':'upper-wall-too-shallow'}
    regions={
        'continuousHeader':(l-FLANK_STRIP,r+FLANK_STRIP,head+TRIM,ceiling),
        'leftPier':(l-FLANK_STRIP,l-TRIM,sill+.12,head-.12),
        'rightPier':(r+TRIM,r+FLANK_STRIP,sill+.12,head-.12)}
    evidence={key:support(x,y,n,*region) for key,region in regions.items()}
    # Use every retained return for a negative check. A panel near the rear face
    # of the modeled slab can contradict the opening even when the front band is empty.
    # Project to the actual modeled cut rather than the tilted observation-plane height.
    full = xyz - origin
    evidence['interiorFace'] = support(full @ horizontal, full @ vertical, full @ facing,
                                       l+TRIM, r-TRIM, sill+.12, head-.12)
    evidence['interiorSlab']=support(xyz@along,xyz[:,1],xyz@normal-plane.mean(),left+TRIM,right-TRIM,
                                    bottom[1]+.12,top[1]-.12,depth_limit=depth/2+.01)
    if any(evidence[key]['minPointsPerCell']<MIN_HITS for key in ('continuousHeader','leftPier','rightPier')):
        return {'status':'incomplete-wall-surface-support','coverage':evidence}
    if evidence['interiorFace']['points']:
        return {'status':'conflicting-opening-face-returns','coverage':evidence}
    if evidence['interiorSlab']['points']:
        return {'status':'conflicting-opening-slab-returns','coverage':evidence}
    base=along*ends[0,0]+normal*plane.mean()+np.array([0,lower,0])
    return {'status':'review-candidate','coverage':evidence,'flanks':names,
            'componentIds':[w['componentId'] for w in pair],
            'baseWorldYUp':base.tolist(),'alongWorldYUp':along.tolist(),
            'length':float(ends[1,1]-ends[0,0]),'height':float(upper-lower),'thickness':float(depth),
            'openingOffset':float(left-ends[0,0]),'openingWidth':float(right-left),
            'openingHeight':float(top[1]-fitted_bottom),'sill':max(0.,float(fitted_bottom-lower)),
            'sillFit':sill_fit,'observedLandmarksWorldYUp':points.tolist()}


def _matrix(c):
    pos=c['baseWorldYUp']
    v=c['alongWorldYUp']
    m=np.eye(4)
    m[:3,0]=[v[0],-v[2],0]
    m[:3,1]=[v[2],v[0],0]
    m[:3,3]=[pos[0],-pos[2],pos[1]]
    return m


def write_candidate(path, c, source, scale_source, opening_key):
    from ifcopenshell.api import aggregate, context, feature, geometry, project, pset, root, spatial, unit
    file=project.create_file(version='IFC4')
    proj=root.create_entity(file,'IfcProject',name='BrainSNN split-wall review subset')
    unit.assign_unit(file,units=[unit.add_si_unit(file,unit_type=u) for u in ('LENGTHUNIT','AREAUNIT','VOLUMEUNIT')])
    model=context.add_context(file,context_type='Model')
    body=context.add_context(file,context_type='Model',context_identifier='Body',target_view='MODEL_VIEW',parent=model)
    parent=proj
    for cls,title in [('IfcSite','Source capture'),('IfcBuilding','Local review'),('IfcBuildingStorey','Capture level')]:
        child=root.create_entity(file,cls,name=title)
        aggregate.assign_object(file,products=[child],relating_object=parent)
        parent=child
    wall=root.create_entity(file,'IfcWall',name='Candidate combined wall')
    spatial.assign_container(file,products=[wall],relating_structure=parent)
    opening=root.create_entity(file,'IfcOpeningElement',predefined_type='OPENING',name=opening_key)
    feature.add_feature(file,feature=opening,element=wall)
    props={'Reviewed':False,'PhysicalRobotValidated':False,'MetricVerified':False,
           'Purpose':'Separate candidate IFC for operator review','ScaleBasis':scale_source,
           'ThicknessBasis':'Inherited modeled flank thickness',
           'CoverageScope':'No clearance or walkability validation',
           'LeftSourceComponentId':c['componentIds'][0],'RightSourceComponentId':c['componentIds'][1],
           'HeaderPoints':c['coverage']['continuousHeader']['points'],
           **{k:v for k,v in source.items() if isinstance(v,str) and k.endswith('Sha256')}}
    placement=_matrix(c)
    for product,length,height,thick,start,sill in [
        (wall,c['length'],c['height'],c['thickness'],0.,0.),
        (opening,c['openingWidth'],c['openingHeight'],c['thickness']+.02,c['openingOffset'],c['sill'])]:
        rep=geometry.add_wall_representation(file,context=body,length=length,height=height,
                                             thickness=thick,offset=-thick/2)
        geometry.assign_representation(file,product=product,representation=rep)
        world=placement.copy()
        world[:3,3]=(placement@np.array([start,0,sill,1]))[:3]
        geometry.edit_object_placement(file,product=product,matrix=world)
        group=pset.add_pset(file,product=product,name='Pset_BrainSNNProposal')
        pset.edit_pset(file,pset=group,properties=dict(props))
    file.write(str(path))


def readback(path,c,source):
    """Check native tessellated world corners, length units and the actual cut host volume."""
    import ifcopenshell
    import ifcopenshell.geom
    from ifcopenshell.util import element, shape, unit
    file=ifcopenshell.open(str(path))
    walls=file.by_type('IfcWall'); holes=file.by_type('IfcOpeningElement'); cuts=file.by_type('IfcRelVoidsElement')
    if (file.schema!='IFC4' or (len(walls),len(holes),len(cuts))!=(1,1,1) or unit.calculate_unit_scale(file)!=1.
            or cuts[0].RelatingBuildingElement!=walls[0] or cuts[0].RelatedOpeningElement!=holes[0]):
        raise ValueError('Candidate IFC unit, product count or host relation mismatch.')
    for product in [*walls,*holes]:
        props=element.get_pset(product,'Pset_BrainSNNProposal')
        if (not props or props.get('Reviewed') is not False or props.get('sourcePlySha256')!=source['sourcePlySha256']
                or props.get('sceneSha256')!=source['sceneSha256'] or props.get('sourceIfcSha256')!=source['sourceIfcSha256']
                or any(props.get(k) != v for k, v in source.items() if k.endswith('Sha256') and isinstance(v, str))
                or props.get('HeaderPoints')!=c['coverage']['continuousHeader']['points']):
            raise ValueError('Candidate IFC source or review provenance mismatch.')
    settings=ifcopenshell.geom.settings(); settings.set('use-world-coords',True)
    mesh=ifcopenshell.geom.create_shape(settings,holes[0])
    native=shape.get_vertices(mesh.geometry)
    transform=_matrix(c)
    x,z,t=c['openingOffset'],c['sill'],(c['thickness']+.02)/2
    expected=np.array([(transform@[xx,yy,zz,1])[:3] for xx,yy,zz in itertools.product(
        (x,x+c['openingWidth']),(-t,t),(z,z+c['openingHeight']))])
    distances=np.linalg.norm(native[:,None,:]-expected[None,:,:],axis=2)
    worst=max(distances.min(axis=1).max(),distances.min(axis=0).max())
    solid=ifcopenshell.geom.create_shape(settings,walls[0])
    volume=abs(shape.get_volume(solid.geometry))
    target=(c['length']*c['height']-c['openingWidth']*c['openingHeight'])*c['thickness']
    if worst>1e-5 or abs(volume-target)>1e-5:
        raise ValueError('Opening world corners or net wall volume failed native IFC readback.')
    local=(native-transform[:3,3])@transform[:3,:3]
    return {'openingWidthMeters':float(np.ptp(local[:,0])),'openingHeightMeters':float(np.ptp(local[:,2])),
            'maximumCornerErrorMeters':float(worst),'netWallVolumeM3':float(volume),'expectedNetWallVolumeM3':float(target),
            'wallCount':1,'openingCount':1,'voidRelationCount':1,'units':'m'}


def _recapture(fit):
    cells = fit.get('coverage', {})
    instructions = []
    for key, region in [('continuousHeader', 'header above the opening'),
                        ('leftPier', 'wall beside the first jamb'), ('rightPier', 'wall beside the second jamb')]:
        row = cells.get(key)
        if row and row['cellsWithTwoReturns'] < row['cells']:
            instructions.append(f"Move sideways while keeping the {region} visible in several views.")
    if any(cells.get(k, {}).get('points') for k in ('interiorFace', 'interiorSlab')):
        instructions.append('Inspect the opening for an obstruction and record both faces from a different angle.')
    if fit.get('status') == 'needs-operator-review':
        return []
    if not instructions and fit.get('status') != 'review-candidate':
        instructions.append('Check the split host, jamb marks, sill and soffit against the original frames.')
    return instructions


def assemble(case,run,build,out,opening='entry', *, recover_tracks=False):
    case,run,build,out=map(Path,(case,run,build,out))
    proposal=doorway_proposal.propose(case,run,build,opening)
    source=dict(proposal['source'])
    manifest=rc.read_json(build/'build.json')
    source['sourceIfcSha256']=rc.sha(build/'scene/scene.ifc')
    if source['sourceIfcSha256']!=manifest.get('ifcSha256'):
        raise ValueError('The original IFC differs from the source-bound build.')
    report={'schema':'brainsnn.doorway-assembly.v1','source':source,'openingKey':opening,
            'scaleBasis':proposal['scale']['source'],'syntheticFixture':proposal['syntheticFixture'],
            'surveyAccuracyValidated':False,'thicknessBasis':'inherited modeled flank thickness',
            'coverageScope':'Lack of interior returns cannot establish clearance. Space beyond the sampled slab remains unknown.',
            'reviewed':False,'mapUpdated':False,'metricVerified':False,'physicalRobotValidated':False,
            'status':'abstained','reason':proposal['status']}
    for key in ('observedLandmarksWorldYUp', 'rejectedSills'):
        if key in proposal:
            report[key] = proposal[key]
    tracks = None
    if recover_tracks and proposal['engine'] != 'slamer-v2':
        raise ValueError('Five-view track recovery requires SLAMer video.')
    if recover_tracks and proposal['status'] == 'needs-operator-review':
        # Preserve the established, explicitly reviewed single-wall workflow.
        report.update(singleWallProposal=proposal, status='needs-operator-review')
        report.pop('reason')
    if proposal['status']=='split-host':
        capture=rc.validate_capture(case)
        record=rc.read_json(run/'run.json')
        arm=next(a for a in record['runs'] if a['engine']==proposal['engine'])
        _,cameras=rc.completed_cameras(run,arm,capture)
        cloud=rc.read_json(build/'arena-cloud.json',16*1024**2)
        scene=rc.read_json(build/'scene/scene.json')
        marks=rc.read_json(run/'annotations.json')
        pts,_=doorway_proposal.observed_points(cameras,marks,capture,cloud)
        fit=candidate(pts,scene['walls'],proposal['jambHosts'],cloud['points'],scene['floor_y'])
        if recover_tracks and fit['status'] == 'incomplete-wall-surface-support':
            report['originalFit'] = fit
            if any(fit['coverage'][key]['points'] for key in ('interiorFace', 'interiorSlab')):
                # No extra surface support could cancel this contradiction.
                report['recovery'] = {'status': 'vetoed-by-aperture-returns'}
            else:
                from . import doorway_tracks
                tracks, details = doorway_tracks.recover(case, capture, cameras, cloud['fromSource'], pts)
                original = np.asarray(cloud['points'], dtype=float)[:, :3]
                combined = np.vstack((original, tracks[:, 1:4]))
                fit = candidate(pts, scene['walls'], proposal['jambHosts'], combined, scene['floor_y'])
                report['recovery'] = {'status': 'rechecked', **details}
        report.update(status=fit['status'],candidate=fit)
        report.pop('reason')
    report['recapture'] = _recapture(report.get('candidate', report))
    report['routeApproved'] = False
    if recover_tracks:
        from .fleet_nav2 import load_nav2_map
        grid = load_nav2_map(build / 'nav2')
        if (grid.revision_sha256 != manifest.get('mapSha256')
                or grid.source_scene_sha256 != source['sceneSha256']
                or grid.source_cloud_sha256 != source['cloudSha256']):
            raise ValueError('Doorway floor map differs from the original build.')
        source['mapSha256'] = grid.revision_sha256
        free = sum(row.count('.') for row in grid.scene.rows)
        report['freeCellsInOriginalMap'] = free
        if not free:
            report['recapture'].append('No map cells have sufficient floor evidence. Film the threshold and both approaches from several low, sideways views.')
    # Recheck the source commitment after all reused receipts and points were read.
    if doorway_proposal.propose(case,run,build,opening)!=proposal or rc.sha(build/'scene/scene.ifc')!=source['sourceIfcSha256']:
        raise ValueError('Source geometry or annotations changed during fitting.')
    out.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        stage=Path(tmp)/'output'; stage.mkdir()
        if tracks is not None:
            path = stage / 'tracks.npy'
            np.save(path, tracks.astype('<f8'), allow_pickle=False)
            source['doorwayTracksSha256'] = rc.sha(path)
            source['doorwayTrackerSha256'] = report['recovery']['algorithmSha256']
        if report['status']=='review-candidate':
            file=stage/'candidate.ifc'
            write_candidate(file,fit,source,report['scaleBasis'],opening)
            report['nativeReadback']=readback(file,fit,source)
            report['ifcSha256']=rc.sha(file)
        rc.write_json(stage/'assembly.json',report)
        _publish_directory(stage,out)
    return report


def automatic_review(case, run, build, out, opening='entry'):
    """A separate sidecar for an unreviewed SLAMer arm. Never alter its score."""
    try:
        fit = assemble(case, run, build, out, opening, recover_tracks=True)
    except (ValueError, RuntimeError, OSError, KeyError, ImportError, np.linalg.LinAlgError) as exc:
        return {'status': 'unavailable', 'reason': str(exc)[:500], 'routeApproved': False}
    summary = {key: fit[key] for key in ('status', 'recapture', 'routeApproved', 'freeCellsInOriginalMap')}
    summary.update(assemblySha256=rc.sha(Path(out) / 'assembly.json'),
                   sourceVideoSha256=fit['source']['sourceVideoSha256'],
                   syntheticFixture=fit['syntheticFixture'])
    if 'recovery' in fit:
        summary.update(originalStatus=fit['originalFit']['status'], recovery=fit['recovery']['status'],
                       acceptedTracks=fit['recovery'].get('acceptedTracks', 0))
    if 'nativeReadback' in fit:
        summary.update(widthMeters=fit['nativeReadback']['openingWidthMeters'],
                       heightMeters=fit['nativeReadback']['openingHeightMeters'])
    elif 'singleWallProposal' in fit:
        proposal = fit['singleWallProposal']['candidate']
        summary.update(status='needs-operator-review', widthMeters=proposal['widthMeters'],
                       heightMeters=proposal['heightMeters'])
    elif 'reason' in fit:
        summary['reason'] = fit['reason']
    return summary


def main():
    p=argparse.ArgumentParser(description=__doc__,formatter_class=argparse.RawDescriptionHelpFormatter)
    for k in ('case','run','build','out'):
        p.add_argument('--'+k,type=Path,required=True)
    p.add_argument('--opening',default='entry')
    p.add_argument('--recover-tracks', action='store_true', help='Retry sparse split walls with five-view SLAMer tracks.')
    try:
        report=assemble(**vars(p.parse_args()))
    except (KeyError,ValueError,OSError,RuntimeError) as exc:
        p.exit(2,str(exc)+'\n')
    print(report['status'])
    return 0 if report['status'] in ('review-candidate', 'needs-operator-review') else 3


if __name__=='__main__':
    raise SystemExit(main())
