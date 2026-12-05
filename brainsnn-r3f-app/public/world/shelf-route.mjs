import { routeWorld } from './core.mjs';
import { lookupSku, inventoryPlanningHold } from './shelf-inventory-data.mjs';

const CART = Object.freeze({width:0.35, depth:0.35, margin:0.1, speed:0.65});

// An operator chooses the aisle point. A nearby shelf pin alone does not imply clear floor or grasp reach.
export function planShelfVisit(inventory, sku, goal, selectedShelfId) {
  const result = lookupSku(inventory, sku);
  const shelf = selectedShelfId
    ? result.shelves.find(candidate => candidate.id === selectedShelfId)
    : result.shelves.length === 1 ? result.shelves[0] : undefined;
  if (!shelf) throw Error('Choose one reviewed shelf for this SKU before planning a visit.');
  const hold = inventoryPlanningHold(inventory);
  if (hold) throw Error(hold);
  if (!Number.isFinite(goal?.x) || !Number.isFinite(goal?.z)) throw Error('Choose an aisle point on the floor plan.');
  const shelfDistanceM = Math.hypot(goal.x-shelf.xM, goal.z-shelf.zM);
  if (shelfDistanceM > 2) throw Error('Choose an aisle point within 2 m of the reviewed shelf pin.');
  const plan = routeWorld(inventory.world, CART, goal);
  return {...plan, shelf, shelfDistanceM, distanceM:plan.distance};
}
