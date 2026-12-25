var ROLE_WORKER = 'worker';
var ROLE_HARVESTER = 'harvester';
var ROLE_HAULER = 'hauler';
var ROLE_BUILDER = 'builder';
var ROLE_UPGRADER = 'upgrader';
var TARGET_WORKERS = 3;
var AI_VERSION = 'bootstrap-23';
var BASIC_WORKER_BODY = [WORK, CARRY, MOVE];
var REPLACEMENT_TRAVEL_TICKS = 25;
var SPAWN_LOG_INTERVAL = 25;
var PLANNING_INTERVAL = 50;
var MAX_NEW_SITES_PER_RUN = 3;
var MAX_ROOM_SITES = 15;
var MAX_GLOBAL_SITES = 90;
var MAX_ROAD_SITES = 5;
var BUILDER_SITES_PER_CREEP = 5;
var TOWER_ENERGY_TARGET_RATIO = 0.75;
var TOWER_REPAIR_ENERGY_RATIO = 0.8;
var TOWER_REPAIR_HITS_RATIO = 0.3;
var STORAGE_WITHDRAW_RESERVE = 1000;
var ROOM_STATUS_LOG_INTERVAL = 100;
var STORAGE_LOW_ENERGY = 2000;
var STORAGE_SURPLUS_ENERGY = 20000;
var MIN_DROPPED_ENERGY = 30;
var CONTROLLER_CONTAINER_TARGET = 1000;
var STORAGE_SECOND_UPGRADER_ENERGY = 5000;
var MAX_UPGRADERS = 3;
var HAULER_BACKLOG_HIGH_PER_SOURCE = 1500;
var HAULER_BACKLOG_LOW_PER_SOURCE = 500;
var HOSTILE_LOG_INTERVAL = 25;
var HOSTILE_NOTIFY_INTERVAL = 500;
var CORE_RAMPART_MIN_RCL = 3;
var RAMPART_REPAIR_TARGET = 50000;
var RAMPART_EMERGENCY_HITS = 5000;
var TOWER_DEFENSE_ENERGY_RESERVE = 200;
var MAINTENANCE_HITS_RATIO = 0.6;
var CRITICAL_ROAD_HITS_RATIO = 0.3;
var CRITICAL_ROADS_PER_EXTRA_BUILDER = 3;
var MAX_BUILDERS = 2;
var EXTENSION_SEARCH_RANGE = 8;
var MAX_EXTENSION_PATH_DETOUR = 4;
var HAULER_REBALANCE_INTERVAL = 100;
var RCL6_STORAGE_TARGET = 50000;
var LINK_TRANSFER_MINIMUM = 400;

function getBodyCost(body) {
    return _.sum(body, function (part) {
        return BODYPART_COST[part];
    });
}

function selectWorkerBody(room, productiveWorkerCount) {
    if (productiveWorkerCount === 0) {
        return BASIC_WORKER_BODY;
    }

    if (room.energyCapacityAvailable >= 600) {
        return [WORK, CARRY, MOVE, WORK, CARRY, MOVE, WORK, CARRY, MOVE];
    }

    if (room.energyCapacityAvailable >= 400) {
        return [WORK, CARRY, MOVE, WORK, CARRY, MOVE];
    }

    return BASIC_WORKER_BODY;
}

function repeatBodyPattern(pattern, energyCapacity, maximumParts) {
    var body = [];
    var patternCost = getBodyCost(pattern);

    while (body.length + pattern.length <= maximumParts &&
           getBodyCost(body) + patternCost <= energyCapacity) {
        body = body.concat(pattern);
    }

    return body;
}

function getHaulerCarryParts(room) {
    var body = repeatBodyPattern(
        [CARRY, CARRY, MOVE],
        room.energyCapacityAvailable,
        18
    );
    return Math.max(2, _.filter(body, function (part) {
        return part === CARRY;
    }).length);
}

function getSourceBacklog(pair) {
    var droppedEnergy = _.sum(pair.container.pos.findInRange(
        FIND_DROPPED_RESOURCES,
        1,
        {
            filter: function (resource) {
                return resource.resourceType === RESOURCE_ENERGY;
            }
        }
    ), function (resource) {
        return resource.amount;
    });

    return pair.container.store[RESOURCE_ENERGY] + droppedEnergy;
}

function selectRoleBody(room, role) {
    if (role === ROLE_HARVESTER) {
        if (room.energyCapacityAvailable >= 750) {
            return [WORK, WORK, WORK, WORK, WORK, CARRY, MOVE, MOVE, MOVE];
        }
        if (room.energyCapacityAvailable >= 550) {
            return [WORK, WORK, WORK, WORK, CARRY, MOVE, MOVE];
        }
        return room.energyCapacityAvailable >= 300 ?
            [WORK, WORK, CARRY, MOVE] : BASIC_WORKER_BODY;
    }

    if (role === ROLE_HAULER) {
        return repeatBodyPattern(
            [CARRY, CARRY, MOVE],
            room.energyCapacityAvailable,
            18
        ) || [CARRY, CARRY, MOVE];
    }

    var workBody = repeatBodyPattern(
        [WORK, CARRY, MOVE],
        room.energyCapacityAvailable,
        18
    );
    return workBody.length > 0 ? workBody : BASIC_WORKER_BODY;
}

function getSourceContainers(room) {
    var sources = room.find(FIND_SOURCES);
    var containers = room.find(FIND_STRUCTURES, {
        filter: function (structure) {
            return structure.structureType === STRUCTURE_CONTAINER;
        }
    });
    var pairs = [];

    for (var sourceIndex = 0; sourceIndex < sources.length; sourceIndex++) {
        for (var containerIndex = 0; containerIndex < containers.length; containerIndex++) {
            if (sources[sourceIndex].pos.inRangeTo(containers[containerIndex], 1)) {
                pairs.push({
                    source: sources[sourceIndex],
                    container: containers[containerIndex]
                });
                break;
            }
        }
    }

    return pairs;
}

function getControllerContainer(room) {
    if (!room.controller) {
        return null;
    }

    var sourceContainerIds = {};
    _.each(getSourceContainers(room), function (pair) {
        sourceContainerIds[pair.container.id] = true;
    });

    return room.controller.pos.findInRange(FIND_STRUCTURES, 3, {
        filter: function (structure) {
            return structure.structureType === STRUCTURE_CONTAINER &&
                   !sourceContainerIds[structure.id];
        }
    })[0] || null;
}

function getEnergyBudget(room) {
    if (!room.storage) {
        return 'CONTAINER';
    }

    var energy = room.storage.store[RESOURCE_ENERGY];
    if (energy < STORAGE_LOW_ENERGY) {
        return 'LOW';
    }
    if (energy >= STORAGE_SURPLUS_ENERGY) {
        return 'SURPLUS';
    }
    return 'NORMAL';
}

function canHarvestAndCarry(creep) {
    return creep.getActiveBodyparts(WORK) > 0 &&
           creep.getActiveBodyparts(CARRY) > 0;
}

function shouldCountForSpawnTarget(creep, replacementLeadTime) {
    return canHarvestAndCarry(creep) &&
           (creep.ticksToLive === undefined ||
            creep.ticksToLive > replacementLeadTime);
}

function logSpawnStatus(spawn, message) {
    if (!Memory.spawnStatus) {
        Memory.spawnStatus = {};
    }

    var previous = Memory.spawnStatus[spawn.name];

    if (!previous || previous.message !== message ||
        Game.time - previous.tick >= SPAWN_LOG_INTERVAL) {
        console.log('Spawn ' + spawn.name + ': ' + message);
        Memory.spawnStatus[spawn.name] = {
            message: message,
            tick: Game.time
        };
    }
}

function reportVersion() {
    if (Memory.aiVersion !== AI_VERSION) {
        console.log('AI version: ' + AI_VERSION);
        Memory.aiVersion = AI_VERSION;
    }
}

function clearDeadCreepMemory() {
    for (var name in Memory.creeps) {
        if (!Game.creeps[name]) {
            delete Memory.creeps[name];
        }
    }
}

function countAvailableRoleCreeps(room, role, replacementLeadTime) {
    return _.filter(Game.creeps, function (creep) {
        return creep.memory.role === role &&
               creep.room.name === room.name &&
               (creep.ticksToLive === undefined ||
                creep.ticksToLive > replacementLeadTime);
    }).length;
}

function selectNextRole(room, sourceContainers) {
    var constructionSites = room.find(FIND_MY_CONSTRUCTION_SITES);
    var nonRoadSites = _.filter(constructionSites, function (site) {
        return site.structureType !== STRUCTURE_ROAD;
    });
    var totalContainerEnergy = _.sum(sourceContainers, function (pair) {
        return getSourceBacklog(pair);
    });
    var totalHaulRange = _.sum(sourceContainers, function (pair) {
        return pair.container.pos.getRangeTo(room.find(FIND_MY_SPAWNS)[0]);
    });
    var haulerCarryParts = getHaulerCarryParts(room);
    var requiredCarryParts = Math.ceil(totalHaulRange * 2 * 10 / 50);
    var haulerTarget = Math.max(
        1,
        Math.ceil(requiredCarryParts / haulerCarryParts)
    );
    var maintenanceTargets = room.find(FIND_STRUCTURES, {
        filter: function (structure) {
            return (structure.structureType === STRUCTURE_CONTAINER ||
                    structure.structureType === STRUCTURE_ROAD) &&
                   structure.hits < structure.hitsMax * MAINTENANCE_HITS_RATIO;
        }
    });
    var criticalRoads = _.filter(maintenanceTargets, function (structure) {
        return structure.structureType === STRUCTURE_ROAD &&
               structure.hits < structure.hitsMax * CRITICAL_ROAD_HITS_RATIO;
    }).length;
    var builderTarget = 0;

    if (constructionSites.length > 0) {
        builderTarget = Math.min(MAX_BUILDERS, Math.max(1, Math.ceil(
            Math.max(1, nonRoadSites.length) / BUILDER_SITES_PER_CREEP
        )));
    } else if (maintenanceTargets.length > 0) {
        builderTarget = 1;
    }

    if (criticalRoads >= CRITICAL_ROADS_PER_EXTRA_BUILDER) {
        builderTarget = MAX_BUILDERS;
    }

    if (totalContainerEnergy >
        HAULER_BACKLOG_HIGH_PER_SOURCE * sourceContainers.length) {
        room.memory.haulerBacklogBoost = true;
    } else if (totalContainerEnergy <
               HAULER_BACKLOG_LOW_PER_SOURCE * sourceContainers.length) {
        room.memory.haulerBacklogBoost = false;
    }

    if (room.memory.haulerBacklogBoost) {
        haulerTarget++;
    }

    var upgraderTarget = 1;
    if (room.storage &&
        room.storage.store[RESOURCE_ENERGY] >= STORAGE_SECOND_UPGRADER_ENERGY) {
        upgraderTarget = 2;
    }
    if (room.storage && getEnergyBudget(room) === 'SURPLUS') {
        upgraderTarget = MAX_UPGRADERS;
    }

    var roleTargets = [
        { role: ROLE_HARVESTER, count: sourceContainers.length },
        { role: ROLE_HAULER, count: haulerTarget },
        { role: ROLE_BUILDER, count: builderTarget },
        { role: ROLE_UPGRADER, count: upgraderTarget }
    ];

    for (var index = 0; index < roleTargets.length; index++) {
        var target = roleTargets[index];
        var body = selectRoleBody(room, target.role);
        var replacementLeadTime = body.length * CREEP_SPAWN_TIME +
                                  REPLACEMENT_TRAVEL_TICKS;

        if (countAvailableRoleCreeps(room, target.role, replacementLeadTime) <
            target.count) {
            return { role: target.role, body: body, target: target.count };
        }
    }

    return null;
}

function spawnCreepForRole(spawn, role, body, currentCount, targetCount) {
    var bodyCost = getBodyCost(body);

    if (spawn.room.energyAvailable < bodyCost) {
        return;
    }

    var name = role + Game.time + '-' + spawn.name;
    var result = spawn.spawnCreep(
        body,
        name,
        { memory: { role: role, working: false } }
    );

    if (result === OK) {
        console.log(
            'Spawning ' + name + ' (' + currentCount + '/' +
            targetCount + ', cost: ' + bodyCost + ')'
        );
    } else {
        logSpawnStatus(spawn, 'spawn failed with code ' + result);
    }
}

function spawnCreeps() {
    for (var spawnName in Game.spawns) {
        var spawn = Game.spawns[spawnName];
        var sourceContainers = getSourceContainers(spawn.room);
        var workers = _.filter(Game.creeps, function (creep) {
            return creep.memory.role === ROLE_WORKER &&
                   creep.room.name === spawn.room.name;
        });
        var productiveWorkers = _.filter(workers, canHarvestAndCarry);
        var body = selectWorkerBody(spawn.room, productiveWorkers.length);
        var bodyCost = getBodyCost(body);
        var replacementLeadTime = body.length * CREEP_SPAWN_TIME +
                                  REPLACEMENT_TRAVEL_TICKS;
        var availableWorkers = _.filter(workers, function (creep) {
            return shouldCountForSpawnTarget(creep, replacementLeadTime);
        });

        if (!spawn.spawning && productiveWorkers.length === 0 &&
            countAvailableRoleCreeps(spawn.room, ROLE_HARVESTER, 0) === 0) {
            if (spawn.room.energyAvailable < bodyCost) {
                logSpawnStatus(
                    spawn,
                    'recovery waiting for energy (' +
                    spawn.room.energyAvailable + '/' + bodyCost + ')'
                );
            } else {
                spawnCreepForRole(spawn, ROLE_WORKER, BASIC_WORKER_BODY, 0, 1);
            }
        } else if (!spawn.spawning && sourceContainers.length === 0 &&
                   availableWorkers.length < TARGET_WORKERS) {
            spawnCreepForRole(
                spawn,
                ROLE_WORKER,
                body,
                availableWorkers.length,
                TARGET_WORKERS
            );
        } else if (!spawn.spawning && sourceContainers.length > 0) {
            var nextRole = selectNextRole(spawn.room, sourceContainers);

            if (nextRole) {
                var currentCount = countAvailableRoleCreeps(
                    spawn.room,
                    nextRole.role,
                    nextRole.body.length * CREEP_SPAWN_TIME +
                    REPLACEMENT_TRAVEL_TICKS
                );
                spawnCreepForRole(
                    spawn,
                    nextRole.role,
                    nextRole.body,
                    currentCount,
                    nextRole.target
                );
            }
        }

        if (spawn.spawning) {
            var spawningCreep = Game.creeps[spawn.spawning.name];
            spawn.room.visual.text(
                'Spawning ' + spawn.spawning.name,
                spawn.pos.x + 1,
                spawn.pos.y,
                { align: 'left', opacity: 0.8 }
            );
        }
    }
}

function updateWorkingState(creep) {
    if (creep.memory.working && creep.store[RESOURCE_ENERGY] === 0) {
        creep.memory.working = false;
        creep.say('harvest');
    }

    if (!creep.memory.working && creep.store.getFreeCapacity() === 0) {
        creep.memory.working = true;
        creep.say('work');
    }
}

function harvestEnergy(creep) {
    var source = creep.pos.findClosestByPath(FIND_SOURCES_ACTIVE);
    if (source && creep.harvest(source) === ERR_NOT_IN_RANGE) {
        creep.moveTo(source, { visualizePathStyle: { stroke: '#ffaa00' } });
    }
}

function collectRecoverableEnergy(creep) {
    var maximumRange = creep.memory.role === ROLE_HAULER ? 50 : 5;
    var dropped = creep.pos.findClosestByPath(FIND_DROPPED_RESOURCES, {
        filter: function (resource) {
            return resource.resourceType === RESOURCE_ENERGY &&
                   resource.amount >= MIN_DROPPED_ENERGY &&
                   creep.pos.getRangeTo(resource) <= maximumRange;
        }
    });

    if (dropped) {
        if (creep.pickup(dropped) === ERR_NOT_IN_RANGE) {
            creep.moveTo(dropped, { visualizePathStyle: { stroke: '#ffff00' } });
        }
        return true;
    }

    var storeTarget = creep.pos.findClosestByPath(FIND_TOMBSTONES, {
        filter: function (tombstone) {
            return tombstone.store[RESOURCE_ENERGY] > 0 &&
                   creep.pos.getRangeTo(tombstone) <= maximumRange;
        }
    }) || creep.pos.findClosestByPath(FIND_RUINS, {
        filter: function (ruin) {
            return ruin.store[RESOURCE_ENERGY] > 0 &&
                   creep.pos.getRangeTo(ruin) <= maximumRange;
        }
    });

    if (!storeTarget) {
        return false;
    }

    if (creep.withdraw(storeTarget, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        creep.moveTo(storeTarget, { visualizePathStyle: { stroke: '#ffff00' } });
    }
    return true;
}

function withdrawSourceContainerEnergy(creep) {
    var sourceContainers = _.map(getSourceContainers(creep.room), function (pair) {
        return pair.container;
    });
    sourceContainers = _.filter(sourceContainers, function (structure) {
        return structure.store[RESOURCE_ENERGY] > 0;
    });
    var container = creep.pos.findClosestByPath(sourceContainers);

    if (!container) {
        return false;
    }

    if (creep.withdraw(container, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        creep.moveTo(container, { visualizePathStyle: { stroke: '#ffaa00' } });
    }
    return true;
}

function withdrawContainerEnergy(creep) {
    var container = creep.pos.findClosestByPath(FIND_STRUCTURES, {
        filter: function (structure) {
            return structure.structureType === STRUCTURE_CONTAINER &&
                   structure.store[RESOURCE_ENERGY] > 0;
        }
    });

    if (!container) {
        return false;
    }

    if (creep.withdraw(container, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        creep.moveTo(container, { visualizePathStyle: { stroke: '#ffaa00' } });
    }
    return true;
}

function withdrawStorageEnergy(creep) {
    var storage = creep.room.storage;

    if (!storage || storage.store[RESOURCE_ENERGY] <= STORAGE_WITHDRAW_RESERVE ||
        (creep.memory.role === ROLE_UPGRADER &&
         getEnergyBudget(creep.room) === 'LOW')) {
        return false;
    }

    if (creep.withdraw(storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        creep.moveTo(storage, { visualizePathStyle: { stroke: '#ffaa00' } });
    }
    return true;
}

function withdrawStorageForDistribution(creep) {
    var storage = creep.room.storage;

    if (!storage || storage.store[RESOURCE_ENERGY] <= STORAGE_WITHDRAW_RESERVE) {
        return false;
    }

    var essentialTarget = findEnergyTarget(creep);
    var controllerContainer = getControllerContainer(creep.room);
    var needsEnergy = essentialTarget ||
                      (getEnergyBudget(creep.room) !== 'LOW' &&
                       controllerContainer &&
                       controllerContainer.store[RESOURCE_ENERGY] <
                       CONTROLLER_CONTAINER_TARGET);

    if (!needsEnergy) {
        return false;
    }

    if (creep.withdraw(storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        creep.moveTo(storage, { visualizePathStyle: { stroke: '#ffaa00' } });
    }
    return true;
}

function findEnergyTarget(creep) {
    var essentialTarget = creep.pos.findClosestByPath(FIND_MY_STRUCTURES, {
        filter: function (structure) {
            return (structure.structureType === STRUCTURE_SPAWN ||
                    structure.structureType === STRUCTURE_EXTENSION) &&
                   structure.store.getFreeCapacity(RESOURCE_ENERGY) > 0;
        }
    });

    if (essentialTarget) {
        return essentialTarget;
    }

    return creep.pos.findClosestByPath(FIND_MY_STRUCTURES, {
        filter: function (structure) {
            return structure.structureType === STRUCTURE_TOWER &&
                   structure.store[RESOURCE_ENERGY] <
                   structure.store.getCapacity(RESOURCE_ENERGY) *
                   TOWER_ENERGY_TARGET_RATIO;
        }
    });
}

function transferToEnergyTarget(creep) {
    var target = findEnergyTarget(creep);

    if (!target) {
        return false;
    }

    if (creep.transfer(target, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        creep.moveTo(target, { visualizePathStyle: { stroke: '#ffffff' } });
    }
    return true;
}

function transferToWorkerCreep(creep) {
    var target = creep.pos.findClosestByPath(FIND_MY_CREEPS, {
        filter: function (candidate) {
            return candidate.name !== creep.name &&
                   (candidate.memory.role === ROLE_BUILDER ||
                    candidate.memory.role === ROLE_UPGRADER) &&
                   candidate.store.getFreeCapacity(RESOURCE_ENERGY) > 0;
        }
    });

    if (!target) {
        return false;
    }

    if (creep.transfer(target, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        creep.moveTo(target, { visualizePathStyle: { stroke: '#ffff00' } });
    }
    return true;
}

function transferToControllerContainer(creep) {
    var container = getControllerContainer(creep.room);

    if (!container || container.store[RESOURCE_ENERGY] >=
        CONTROLLER_CONTAINER_TARGET || getEnergyBudget(creep.room) === 'LOW') {
        return false;
    }

    if (creep.transfer(container, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        creep.moveTo(container, { visualizePathStyle: { stroke: '#00ffff' } });
    }
    return true;
}

function getConstructionPriority(site, room) {
    var priorities = {};
    priorities[STRUCTURE_SPAWN] = 1;
    priorities[STRUCTURE_EXTENSION] = 3;
    priorities[STRUCTURE_CONTAINER] = 3;
    priorities[STRUCTURE_TOWER] = 4;
    priorities[STRUCTURE_STORAGE] = 5;
    priorities[STRUCTURE_RAMPART] = 2;
    priorities[STRUCTURE_ROAD] = 10;

    if (room.controller && room.controller.level >= 2 &&
        site.structureType === STRUCTURE_CONTAINER &&
        site.pos.inRangeTo(room.controller, 3)) {
        return 1;
    }

    if (room.controller && room.controller.level >= 3 &&
        site.structureType === STRUCTURE_TOWER &&
        room.find(FIND_MY_STRUCTURES, {
            filter: function (structure) {
                return structure.structureType === STRUCTURE_TOWER;
            }
        }).length === 0) {
        return 2;
    }

    if (room.controller && room.controller.level >= 4) {
        if (site.structureType === STRUCTURE_STORAGE) {
            return 1;
        }
        if (site.structureType === STRUCTURE_EXTENSION) {
            return 3;
        }
    }

    return priorities[site.structureType] || 6;
}

function getClaimedBuilderTargets(creep, memoryKey) {
    var claimed = {};

    for (var name in Game.creeps) {
        var other = Game.creeps[name];
        if (other.name !== creep.name &&
            other.memory.role === ROLE_BUILDER &&
            other.room.name === creep.room.name &&
            other.memory[memoryKey]) {
            claimed[other.memory[memoryKey]] = true;
        }
    }

    return claimed;
}

function findPriorityConstructionSite(creep, reserveTarget) {
    var claimed = reserveTarget ?
        getClaimedBuilderTargets(creep, 'buildTargetId') : {};
    var sites = creep.room.find(FIND_MY_CONSTRUCTION_SITES, {
        filter: function (site) {
            return !claimed[site.id];
        }
    });

    if (sites.length === 0) {
        return null;
    }

    sites.sort(function (left, right) {
        var priorityDifference = getConstructionPriority(left, creep.room) -
                                 getConstructionPriority(right, creep.room);
        return priorityDifference ||
               creep.pos.getRangeTo(left) - creep.pos.getRangeTo(right);
    });
    return sites[0];
}

function findRepairTarget(creep, reserveTarget) {
    var claimed = reserveTarget ?
        getClaimedBuilderTargets(creep, 'repairTargetId') : {};
    var targets = creep.room.find(FIND_STRUCTURES, {
        filter: function (structure) {
            return (structure.structureType === STRUCTURE_CONTAINER ||
                    structure.structureType === STRUCTURE_ROAD) &&
                   structure.hits < structure.hitsMax * MAINTENANCE_HITS_RATIO &&
                   !claimed[structure.id];
        }
    });

    if (targets.length === 0) {
        return null;
    }

    targets.sort(function (left, right) {
        var leftPriority = left.structureType === STRUCTURE_CONTAINER ? 0 : 1;
        var rightPriority = right.structureType === STRUCTURE_CONTAINER ? 0 : 1;
        return leftPriority - rightPriority ||
               left.hits / left.hitsMax - right.hits / right.hitsMax ||
               creep.pos.getRangeTo(left) - creep.pos.getRangeTo(right);
    });
    return targets[0];
}

function deliverBuildOrUpgrade(creep) {
    if (transferToEnergyTarget(creep)) {
        return;
    }

    var constructionSite = findPriorityConstructionSite(creep);

    if (constructionSite) {
        if (creep.build(constructionSite) === ERR_NOT_IN_RANGE) {
            creep.moveTo(constructionSite, {
                visualizePathStyle: { stroke: '#00ff00' },
                range: 3
            });
        }
        return;
    }

    if (creep.room.controller &&
        creep.upgradeController(creep.room.controller) === ERR_NOT_IN_RANGE) {
        creep.moveTo(creep.room.controller, {
            visualizePathStyle: { stroke: '#00ffff' },
            range: 3
        });
    }
}

function runWorker(creep) {
    updateWorkingState(creep);

    if (creep.memory.working) {
        deliverBuildOrUpgrade(creep);
    } else {
        if (!collectRecoverableEnergy(creep)) {
            harvestEnergy(creep);
        }
    }
}

function assignHarvesterPair(creep, pairs) {
    var assignments = {};

    for (var name in Game.creeps) {
        var other = Game.creeps[name];
        if (other.name !== creep.name &&
            other.memory.role === ROLE_HARVESTER &&
            other.room.name === creep.room.name &&
            other.memory.containerId) {
            assignments[other.memory.containerId] = true;
        }
    }

    var pair = _.find(pairs, function (candidate) {
        return !assignments[candidate.container.id];
    }) || pairs[0];

    if (pair) {
        creep.memory.sourceId = pair.source.id;
        creep.memory.containerId = pair.container.id;
    }

    return pair;
}

function rebalanceHarvesterPair(creep, pairs) {
    if (!creep.memory.containerId || pairs.length === 0) {
        return null;
    }

    var assignedCounts = {};
    var assignedToCurrent = [];

    _.each(pairs, function (pair) {
        assignedCounts[pair.container.id] = 0;
    });

    for (var name in Game.creeps) {
        var harvester = Game.creeps[name];
        if (harvester.memory.role !== ROLE_HARVESTER ||
            harvester.room.name !== creep.room.name ||
            assignedCounts[harvester.memory.containerId] === undefined) {
            continue;
        }

        assignedCounts[harvester.memory.containerId]++;
        if (harvester.memory.containerId === creep.memory.containerId) {
            assignedToCurrent.push(harvester);
        }
    }

    var unassignedPair = _.find(pairs, function (pair) {
        return assignedCounts[pair.container.id] === 0;
    });

    if (!unassignedPair || assignedToCurrent.length <= 1) {
        return null;
    }

    assignedToCurrent.sort(function (left, right) {
        var leftTtl = left.ticksToLive === undefined ? 0 : left.ticksToLive;
        var rightTtl = right.ticksToLive === undefined ? 0 : right.ticksToLive;
        return rightTtl - leftTtl || left.name.localeCompare(right.name);
    });

    if (assignedToCurrent[0].name !== creep.name) {
        return null;
    }

    creep.memory.sourceId = unassignedPair.source.id;
    creep.memory.containerId = unassignedPair.container.id;
    creep.say('rebalance');
    return unassignedPair;
}

function getHaulerCarryCapacity(creep) {
    return creep.getActiveBodyparts(CARRY) * CARRY_CAPACITY;
}

function assignHaulerPair(creep, pairs) {
    var assignedCapacity = {};

    _.each(pairs, function (pair) {
        assignedCapacity[pair.container.id] = 0;
    });

    for (var name in Game.creeps) {
        var other = Game.creeps[name];
        if (other.name !== creep.name &&
            other.memory.role === ROLE_HAULER &&
            assignedCapacity[other.memory.containerId] !== undefined) {
            assignedCapacity[other.memory.containerId] +=
                getHaulerCarryCapacity(other);
        }
    }

    var spawn = creep.room.find(FIND_MY_SPAWNS)[0];
    var pair = _.min(pairs, function (candidate) {
        var haulRange = spawn ?
            candidate.container.pos.getRangeTo(spawn) : 1;
        var requiredCapacity = Math.max(1, haulRange * 2 * 10);
        var backlog = getSourceBacklog(candidate);
        var backlogPressure = backlog / Math.max(1, requiredCapacity);

        return assignedCapacity[candidate.container.id] / requiredCapacity -
               backlogPressure;
    });

    if (pair && pair.container) {
        creep.memory.containerId = pair.container.id;
        creep.memory.sourceId = pair.source.id;
        creep.memory.haulerAssignmentTick = Game.time;
    }

    return pair && pair.container ? pair : null;
}

function getHaulerPair(creep) {
    var pairs = getSourceContainers(creep.room);
    var container = creep.memory.containerId &&
                    Game.getObjectById(creep.memory.containerId);
    var source = creep.memory.sourceId &&
                 Game.getObjectById(creep.memory.sourceId);

    var assignmentExpired = !creep.memory.haulerAssignmentTick ||
        Game.time - creep.memory.haulerAssignmentTick >=
        HAULER_REBALANCE_INTERVAL;

    if (container && source && source.pos.inRangeTo(container, 1) &&
        !assignmentExpired) {
        return { source: source, container: container };
    }

    delete creep.memory.containerId;
    delete creep.memory.sourceId;
    delete creep.memory.haulerAssignmentTick;
    return assignHaulerPair(creep, pairs);
}

function collectAssignedSourceEnergy(creep) {
    var pair = getHaulerPair(creep);

    if (!pair) {
        return collectRecoverableEnergy(creep) ||
               withdrawSourceContainerEnergy(creep);
    }

    var dropped = pair.container.pos.findInRange(FIND_DROPPED_RESOURCES, 1, {
        filter: function (resource) {
            return resource.resourceType === RESOURCE_ENERGY &&
                   resource.amount >= MIN_DROPPED_ENERGY;
        }
    });
    dropped.sort(function (left, right) {
        return right.amount - left.amount;
    });

    if (dropped.length > 0) {
        if (creep.pickup(dropped[0]) === ERR_NOT_IN_RANGE) {
            creep.moveTo(dropped[0], {
                visualizePathStyle: { stroke: '#ffff00' }
            });
        }
        return true;
    }

    if (pair.container.store[RESOURCE_ENERGY] > 0) {
        if (creep.withdraw(pair.container, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
            creep.moveTo(pair.container, {
                visualizePathStyle: { stroke: '#ffaa00' }
            });
        }
        return true;
    }

    if (creep.store[RESOURCE_ENERGY] > 0) {
        creep.memory.working = true;
        creep.say('deliver');
        return false;
    }

    creep.moveTo(pair.container, {
        visualizePathStyle: { stroke: '#ffaa00' }
    });
    return true;
}

function runHarvester(creep) {
    var pairs = getSourceContainers(creep.room);
    var source = creep.memory.sourceId && Game.getObjectById(creep.memory.sourceId);
    var container = creep.memory.containerId &&
                    Game.getObjectById(creep.memory.containerId);
    var pair;

    if (source && container) {
        pair = rebalanceHarvesterPair(creep, pairs) ||
               { source: source, container: container };
    } else {
        pair = assignHarvesterPair(creep, pairs);
    }

    if (!pair || !pair.container) {
        harvestEnergy(creep);
        return;
    }

    if (!creep.pos.isEqualTo(pair.container.pos)) {
        creep.moveTo(pair.container, { visualizePathStyle: { stroke: '#ffaa00' } });
        return;
    }

    if (creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
        creep.transfer(pair.container, RESOURCE_ENERGY);
    }
    creep.harvest(pair.source);
}

function runHauler(creep) {
    updateWorkingState(creep);

    if (creep.memory.working) {
        if (!transferToEnergyTarget(creep)) {
            if (transferToControllerContainer(creep)) {
                return;
            }

            var storage = creep.room.storage;

            if (storage && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
                if (creep.transfer(storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
                    creep.moveTo(storage, {
                        visualizePathStyle: { stroke: '#ffff00' }
                    });
                }
            } else if (transferToWorkerCreep(creep)) {
                return;
            } else if (creep.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
                creep.memory.working = false;
                creep.say('collect');
                collectAssignedSourceEnergy(creep);
            } else {
                creep.say('standby');
            }
        }
    } else {
        if (!collectAssignedSourceEnergy(creep) &&
            !withdrawStorageForDistribution(creep) &&
            creep.store[RESOURCE_ENERGY] > 0) {
            creep.memory.working = true;
        }
    }
}

function acquireEnergy(creep) {
    var controllerContainer = creep.memory.role === ROLE_UPGRADER &&
                              getControllerContainer(creep.room);

    if (collectRecoverableEnergy(creep)) {
        return;
    }

    if (controllerContainer && controllerContainer.store[RESOURCE_ENERGY] > 0) {
        if (creep.withdraw(controllerContainer, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
            creep.moveTo(controllerContainer, {
                visualizePathStyle: { stroke: '#00ffff' }
            });
        }
        return;
    }

    if (creep.memory.role === ROLE_UPGRADER && creep.room.storage &&
        getEnergyBudget(creep.room) === 'LOW') {
        creep.say('conserve');
        return;
    }

    if (!withdrawStorageEnergy(creep) &&
        !withdrawContainerEnergy(creep) &&
        creep.getActiveBodyparts(WORK) > 0) {
        harvestEnergy(creep);
    }
}

function runBuilder(creep) {
    updateWorkingState(creep);

    if (!creep.memory.working) {
        delete creep.memory.buildTargetId;
        delete creep.memory.repairTargetId;
        acquireEnergy(creep);
        return;
    }

    var constructionSite = findPriorityConstructionSite(creep, true);
    var repairTarget = findRepairTarget(creep, true);

    if (constructionSite && constructionSite.structureType !== STRUCTURE_ROAD) {
        creep.memory.buildTargetId = constructionSite.id;
        delete creep.memory.repairTargetId;
        if (creep.build(constructionSite) === ERR_NOT_IN_RANGE) {
            creep.moveTo(constructionSite, {
                visualizePathStyle: { stroke: '#00ff00' },
                range: 3
            });
        }
    } else if (repairTarget) {
        creep.memory.repairTargetId = repairTarget.id;
        delete creep.memory.buildTargetId;
        if (creep.repair(repairTarget) === ERR_NOT_IN_RANGE) {
            creep.moveTo(repairTarget, {
                visualizePathStyle: { stroke: '#ff00ff' },
                range: 3
            });
        }
    } else if (constructionSite) {
        creep.memory.buildTargetId = constructionSite.id;
        delete creep.memory.repairTargetId;
        if (creep.build(constructionSite) === ERR_NOT_IN_RANGE) {
            creep.moveTo(constructionSite, {
                visualizePathStyle: { stroke: '#00ff00' },
                range: 3
            });
        }
    } else if (creep.room.controller) {
        delete creep.memory.buildTargetId;
        delete creep.memory.repairTargetId;
        if (creep.upgradeController(creep.room.controller) === ERR_NOT_IN_RANGE) {
            creep.moveTo(creep.room.controller, {
                visualizePathStyle: { stroke: '#00ffff' },
                range: 3
            });
        }
    }
}

function runUpgrader(creep) {
    updateWorkingState(creep);

    if (!creep.memory.working) {
        acquireEnergy(creep);
        return;
    }

    if (creep.room.controller &&
        creep.upgradeController(creep.room.controller) === ERR_NOT_IN_RANGE) {
        creep.moveTo(creep.room.controller, {
            visualizePathStyle: { stroke: '#00ffff' },
            range: 3
        });
    }
}

function isWalkableTerrain(room, x, y) {
    return x > 0 && x < 49 && y > 0 && y < 49 &&
           room.getTerrain().get(x, y) !== TERRAIN_MASK_WALL;
}

function isOpenForBuilding(room, x, y) {
    return isWalkableTerrain(room, x, y) &&
           room.lookForAt(LOOK_STRUCTURES, x, y).length === 0 &&
           room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y).length === 0;
}

function tryCreateSite(room, x, y, structureType, planState) {
    if (planState.remaining <= 0 ||
        room.find(FIND_MY_CONSTRUCTION_SITES).length >= MAX_ROOM_SITES ||
        _.size(Game.constructionSites) >= MAX_GLOBAL_SITES) {
        return false;
    }

    if (structureType === STRUCTURE_ROAD &&
        room.find(FIND_MY_CONSTRUCTION_SITES, {
            filter: function (site) {
                return site.structureType === STRUCTURE_ROAD;
            }
        }).length >= MAX_ROAD_SITES) {
        return false;
    }

    var result = room.createConstructionSite(x, y, structureType);

    if (result === OK) {
        planState.remaining--;
        console.log(
            'Planning ' + structureType + ' at ' + room.name +
            ' (' + x + ',' + y + ')'
        );
        return true;
    }

    return false;
}

function countStructuresAndSites(room, structureType) {
    var structures = room.find(FIND_STRUCTURES, {
        filter: function (structure) {
            return structure.structureType === structureType;
        }
    }).length;
    var sites = room.find(FIND_MY_CONSTRUCTION_SITES, {
        filter: function (site) {
            return site.structureType === structureType;
        }
    }).length;

    return structures + sites;
}

function planSourceContainers(room, spawn, planState) {
    var sources = room.find(FIND_SOURCES);

    for (var sourceIndex = 0;
         sourceIndex < sources.length && planState.remaining > 0;
         sourceIndex++) {
        var source = sources[sourceIndex];
        var nearbyStructures = source.pos.findInRange(FIND_STRUCTURES, 1, {
            filter: function (structure) {
                return structure.structureType === STRUCTURE_CONTAINER;
            }
        });
        var nearbySites = source.pos.findInRange(FIND_MY_CONSTRUCTION_SITES, 1, {
            filter: function (site) {
                return site.structureType === STRUCTURE_CONTAINER;
            }
        });

        if (nearbyStructures.length > 0 || nearbySites.length > 0) {
            continue;
        }

        var candidates = [];
        for (var x = source.pos.x - 1; x <= source.pos.x + 1; x++) {
            for (var y = source.pos.y - 1; y <= source.pos.y + 1; y++) {
                if (isOpenForBuilding(room, x, y)) {
                    candidates.push({ x: x, y: y });
                }
            }
        }
        candidates.sort(function (left, right) {
            var leftRange = spawn.pos.getRangeTo(left.x, left.y);
            var rightRange = spawn.pos.getRangeTo(right.x, right.y);
            return leftRange - rightRange || left.x - right.x || left.y - right.y;
        });

        if (candidates.length > 0) {
            tryCreateSite(
                room,
                candidates[0].x,
                candidates[0].y,
                STRUCTURE_CONTAINER,
                planState
            );
        }
    }
}

function planControllerContainer(room, spawn, planState) {
    if (room.controller.level < 2 || getControllerContainer(room)) {
        return;
    }

    var existingSite = room.controller.pos.findInRange(
        FIND_MY_CONSTRUCTION_SITES,
        3,
        {
            filter: function (site) {
                return site.structureType === STRUCTURE_CONTAINER &&
                       site.pos.findInRange(FIND_SOURCES, 1).length === 0;
            }
        }
    )[0];

    if (existingSite) {
        return;
    }

    var candidates = [];

    for (var x = room.controller.pos.x - 3;
         x <= room.controller.pos.x + 3;
         x++) {
        for (var y = room.controller.pos.y - 3;
             y <= room.controller.pos.y + 3;
             y++) {
            var range = room.controller.pos.getRangeTo(x, y);
            if (range >= 2 && range <= 3 && isOpenForBuilding(room, x, y)) {
                candidates.push({ x: x, y: y, range: range });
            }
        }
    }
    candidates.sort(function (left, right) {
        var leftSpawnRange = spawn.pos.getRangeTo(left.x, left.y);
        var rightSpawnRange = spawn.pos.getRangeTo(right.x, right.y);
        return leftSpawnRange - rightSpawnRange ||
               left.range - right.range || left.x - right.x || left.y - right.y;
    });

    if (candidates.length > 0) {
        tryCreateSite(
            room,
            candidates[0].x,
            candidates[0].y,
            STRUCTURE_CONTAINER,
            planState
        );
    }
}

function planExtensions(room, spawn, planState) {
    var allowed = CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION][room.controller.level] || 0;
    var needed = allowed - countStructuresAndSites(room, STRUCTURE_EXTENSION);
    var candidates = [];

    for (var range = 2; range <= EXTENSION_SEARCH_RANGE; range++) {
        for (var x = spawn.pos.x - range; x <= spawn.pos.x + range; x++) {
            for (var y = spawn.pos.y - range; y <= spawn.pos.y + range; y++) {
                if (spawn.pos.getRangeTo(x, y) === range &&
                    (x + y) % 2 === 0 && isOpenForBuilding(room, x, y)) {
                    var position = new RoomPosition(x, y, room.name);
                    var path = room.findPath(spawn.pos, position, {
                        ignoreCreeps: true,
                        range: 1,
                        swampCost: 5,
                        maxOps: 4000
                    });
                    var lastStep = path[path.length - 1];
                    var pathReachesCandidate = path.length > 0 &&
                        position.getRangeTo(lastStep.x, lastStep.y) <= 1;
                    var directSteps = Math.max(1, range - 1);

                    if (!pathReachesCandidate ||
                        path.length - directSteps > MAX_EXTENSION_PATH_DETOUR) {
                        continue;
                    }

                    var pathCost = _.sum(path, function (step) {
                        var structures = room.lookForAt(
                            LOOK_STRUCTURES,
                            step.x,
                            step.y
                        );
                        var hasRoad = _.some(structures, function (structure) {
                            return structure.structureType === STRUCTURE_ROAD;
                        });

                        if (hasRoad) {
                            return 1;
                        }
                        return room.getTerrain().get(step.x, step.y) ===
                            TERRAIN_MASK_SWAMP ? 5 : 2;
                    });

                    candidates.push({
                        x: x,
                        y: y,
                        range: range,
                        pathLength: path.length,
                        pathCost: pathCost
                    });
                }
            }
        }
    }
    candidates.sort(function (left, right) {
        return left.pathCost - right.pathCost ||
               left.pathLength - right.pathLength ||
               left.range - right.range || left.x - right.x || left.y - right.y;
    });

    for (var index = 0;
         index < candidates.length && needed > 0 && planState.remaining > 0;
         index++) {
        if (tryCreateSite(
            room,
            candidates[index].x,
            candidates[index].y,
            STRUCTURE_EXTENSION,
            planState
        )) {
            needed--;
        }
    }
}

function planTowers(room, spawn, planState) {
    var allowed = CONTROLLER_STRUCTURES[STRUCTURE_TOWER][room.controller.level] || 0;
    var needed = allowed - countStructuresAndSites(room, STRUCTURE_TOWER);

    if (needed <= 0) {
        return;
    }

    var candidates = [];
    for (var range = 2; range <= 4; range++) {
        for (var x = spawn.pos.x - range; x <= spawn.pos.x + range; x++) {
            for (var y = spawn.pos.y - range; y <= spawn.pos.y + range; y++) {
                if (spawn.pos.getRangeTo(x, y) === range &&
                    (x + y) % 2 !== 0 && isOpenForBuilding(room, x, y)) {
                    candidates.push({ x: x, y: y, range: range });
                }
            }
        }
    }
    candidates.sort(function (left, right) {
        return left.range - right.range || left.x - right.x || left.y - right.y;
    });

    for (var index = 0;
         index < candidates.length && needed > 0 && planState.remaining > 0;
         index++) {
        if (tryCreateSite(
            room,
            candidates[index].x,
            candidates[index].y,
            STRUCTURE_TOWER,
            planState
        )) {
            needed--;
        }
    }
}

function isCoreRampartStructure(structure) {
    return structure.structureType === STRUCTURE_SPAWN ||
           structure.structureType === STRUCTURE_STORAGE ||
           structure.structureType === STRUCTURE_TOWER ||
           structure.structureType === STRUCTURE_TERMINAL;
}

function planCoreRamparts(room, planState) {
    if (room.controller.level < CORE_RAMPART_MIN_RCL) {
        return;
    }

    var coreStructures = room.find(FIND_MY_STRUCTURES, {
        filter: isCoreRampartStructure
    });

    coreStructures.sort(function (left, right) {
        var priorities = {};
        priorities[STRUCTURE_SPAWN] = 1;
        priorities[STRUCTURE_TOWER] = 2;
        priorities[STRUCTURE_STORAGE] = 3;
        priorities[STRUCTURE_TERMINAL] = 4;
        return priorities[left.structureType] - priorities[right.structureType];
    });

    for (var index = 0;
         index < coreStructures.length && planState.remaining > 0;
         index++) {
        var structure = coreStructures[index];
        var hasRampart = _.some(
            room.lookForAt(LOOK_STRUCTURES, structure.pos.x, structure.pos.y),
            function (candidate) {
                return candidate.structureType === STRUCTURE_RAMPART;
            }
        );
        var hasRampartSite = _.some(
            room.lookForAt(
                LOOK_CONSTRUCTION_SITES,
                structure.pos.x,
                structure.pos.y
            ),
            function (site) {
                return site.structureType === STRUCTURE_RAMPART;
            }
        );

        if (!hasRampart && !hasRampartSite) {
            tryCreateSite(
                room,
                structure.pos.x,
                structure.pos.y,
                STRUCTURE_RAMPART,
                planState
            );
        }
    }
}

function planStorage(room, spawn, planState) {
    var allowed = CONTROLLER_STRUCTURES[STRUCTURE_STORAGE][room.controller.level] || 0;

    if (allowed <= 0 || countStructuresAndSites(room, STRUCTURE_STORAGE) >= allowed) {
        return;
    }

    var candidates = [];
    for (var range = 2; range <= 4; range++) {
        for (var x = spawn.pos.x - range; x <= spawn.pos.x + range; x++) {
            for (var y = spawn.pos.y - range; y <= spawn.pos.y + range; y++) {
                if (spawn.pos.getRangeTo(x, y) === range &&
                    (x + y) % 2 !== 0 && isOpenForBuilding(room, x, y)) {
                    candidates.push({ x: x, y: y, range: range });
                }
            }
        }
    }
    candidates.sort(function (left, right) {
        var leftControllerRange = room.controller.pos.getRangeTo(left.x, left.y);
        var rightControllerRange = room.controller.pos.getRangeTo(right.x, right.y);
        return left.range - right.range ||
               leftControllerRange - rightControllerRange ||
               left.x - right.x || left.y - right.y;
    });

    if (candidates.length > 0) {
        tryCreateSite(
            room,
            candidates[0].x,
            candidates[0].y,
            STRUCTURE_STORAGE,
            planState
        );
    }
}

function planTerminal(room, spawn, planState) {
    var allowed = CONTROLLER_STRUCTURES[STRUCTURE_TERMINAL][room.controller.level] || 0;

    if (allowed <= 0 || countStructuresAndSites(room, STRUCTURE_TERMINAL) >= allowed) {
        return;
    }

    var anchor = room.storage || spawn;
    var candidates = [];

    for (var range = 1; range <= 3; range++) {
        for (var x = anchor.pos.x - range; x <= anchor.pos.x + range; x++) {
            for (var y = anchor.pos.y - range; y <= anchor.pos.y + range; y++) {
                if (anchor.pos.getRangeTo(x, y) === range &&
                    isOpenForBuilding(room, x, y)) {
                    candidates.push({
                        x: x,
                        y: y,
                        range: range,
                        spawnRange: spawn.pos.getRangeTo(x, y)
                    });
                }
            }
        }
    }

    candidates.sort(function (left, right) {
        return left.range - right.range ||
               left.spawnRange - right.spawnRange ||
               left.x - right.x || left.y - right.y;
    });

    if (candidates.length > 0) {
        tryCreateSite(
            room,
            candidates[0].x,
            candidates[0].y,
            STRUCTURE_TERMINAL,
            planState
        );
    }
}

function planLinks(room, spawn, planState) {
    var allowed = CONTROLLER_STRUCTURES[STRUCTURE_LINK][room.controller.level] || 0;
    var existing = countStructuresAndSites(room, STRUCTURE_LINK);

    if (allowed <= 0 || existing >= allowed) {
        return;
    }

    var anchor = room.storage || spawn;
    var candidates = [];

    if (existing === 0) {
        for (var x = anchor.pos.x - 2; x <= anchor.pos.x + 2; x++) {
            for (var y = anchor.pos.y - 2; y <= anchor.pos.y + 2; y++) {
                if (anchor.pos.getRangeTo(x, y) >= 1 &&
                    isOpenForBuilding(room, x, y)) {
                    candidates.push({
                        x: x,
                        y: y,
                        range: anchor.pos.getRangeTo(x, y),
                        spawnRange: spawn.pos.getRangeTo(x, y)
                    });
                }
            }
        }

        candidates.sort(function (left, right) {
            return left.range - right.range ||
                   left.spawnRange - right.spawnRange ||
                   left.x - right.x || left.y - right.y;
        });

        if (candidates.length > 0) {
            tryCreateSite(
                room,
                candidates[0].x,
                candidates[0].y,
                STRUCTURE_LINK,
                planState
            );
        }
        return;
    }

    var sources = room.find(FIND_SOURCES);
    var linksAndSites = room.find(FIND_STRUCTURES, {
        filter: function (structure) {
            return structure.structureType === STRUCTURE_LINK;
        }
    }).concat(room.find(FIND_MY_CONSTRUCTION_SITES, {
        filter: function (site) {
            return site.structureType === STRUCTURE_LINK;
        }
    }));

    for (var sourceIndex = 0;
         sourceIndex < sources.length && existing < allowed &&
         planState.remaining > 0;
         sourceIndex++) {
        var source = sources[sourceIndex];
        var alreadyLinked = _.some(linksAndSites, function (link) {
            return link.pos.inRangeTo(source, 2);
        });

        if (alreadyLinked) {
            continue;
        }

        candidates = [];
        for (var sourceX = source.pos.x - 2;
             sourceX <= source.pos.x + 2;
             sourceX++) {
            for (var sourceY = source.pos.y - 2;
                 sourceY <= source.pos.y + 2;
                 sourceY++) {
                if (source.pos.getRangeTo(sourceX, sourceY) >= 1 &&
                    isOpenForBuilding(room, sourceX, sourceY)) {
                    candidates.push({
                        x: sourceX,
                        y: sourceY,
                        sourceRange: source.pos.getRangeTo(sourceX, sourceY),
                        anchorRange: anchor.pos.getRangeTo(sourceX, sourceY)
                    });
                }
            }
        }

        candidates.sort(function (left, right) {
            return left.sourceRange - right.sourceRange ||
                   left.anchorRange - right.anchorRange ||
                   left.x - right.x || left.y - right.y;
        });

        if (candidates.length > 0 && tryCreateSite(
            room,
            candidates[0].x,
            candidates[0].y,
            STRUCTURE_LINK,
            planState
        )) {
            existing++;
            linksAndSites.push({
                pos: new RoomPosition(
                    candidates[0].x,
                    candidates[0].y,
                    room.name
                )
            });
        }
    }
}

function getCoreLink(room) {
    var anchor = room.storage || room.find(FIND_MY_SPAWNS)[0];

    if (!anchor) {
        return null;
    }

    return anchor.pos.findInRange(FIND_MY_STRUCTURES, 2, {
        filter: function (structure) {
            return structure.structureType === STRUCTURE_LINK;
        }
    })[0] || null;
}

function runLinks(room) {
    var coreLink = getCoreLink(room);

    if (!coreLink || coreLink.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
        return;
    }

    var sourceLinks = room.find(FIND_MY_STRUCTURES, {
        filter: function (structure) {
            return structure.structureType === STRUCTURE_LINK &&
                   structure.id !== coreLink.id &&
                   structure.cooldown === 0 &&
                   structure.store[RESOURCE_ENERGY] >= LINK_TRANSFER_MINIMUM;
        }
    });

    sourceLinks.sort(function (left, right) {
        return right.store[RESOURCE_ENERGY] - left.store[RESOURCE_ENERGY];
    });

    if (sourceLinks.length > 0) {
        sourceLinks[0].transferEnergy(coreLink);
    }
}

function planRoadPath(room, start, goal, range, planState) {
    var path = room.findPath(start, goal, {
        ignoreCreeps: true,
        range: range,
        swampCost: 2
    });

    for (var index = 0; index < path.length && planState.remaining > 0; index++) {
        var step = path[index];
        var structures = room.lookForAt(LOOK_STRUCTURES, step.x, step.y);
        var sites = room.lookForAt(LOOK_CONSTRUCTION_SITES, step.x, step.y);
        var blocked = _.some(structures, function (structure) {
            return structure.structureType !== STRUCTURE_ROAD &&
                   structure.structureType !== STRUCTURE_RAMPART &&
                   structure.structureType !== STRUCTURE_CONTAINER;
        });
        var roadExists = _.some(structures, function (structure) {
            return structure.structureType === STRUCTURE_ROAD;
        }) || _.some(sites, function (site) {
            return site.structureType === STRUCTURE_ROAD;
        });

        if (!blocked && !roadExists && sites.length === 0) {
            tryCreateSite(room, step.x, step.y, STRUCTURE_ROAD, planState);
        }
    }
}

function planRoads(room, spawn, planState) {
    var sources = room.find(FIND_SOURCES);

    for (var index = 0; index < sources.length && planState.remaining > 0; index++) {
        planRoadPath(room, spawn.pos, sources[index].pos, 1, planState);
    }

    if (room.controller && planState.remaining > 0) {
        planRoadPath(room, spawn.pos, room.controller.pos, 3, planState);
    }
}

function planRoom(room) {
    if (!room.controller || !room.controller.my || room.controller.level < 2 ||
        Game.time % PLANNING_INTERVAL !== 0) {
        return;
    }

    var spawn = room.find(FIND_MY_SPAWNS)[0];
    if (!spawn) {
        return;
    }

    var planState = { remaining: MAX_NEW_SITES_PER_RUN };
    planSourceContainers(room, spawn, planState);
    planControllerContainer(room, spawn, planState);
    planStorage(room, spawn, planState);
    planTerminal(room, spawn, planState);
    planLinks(room, spawn, planState);
    planTowers(room, spawn, planState);
    planCoreRamparts(room, planState);
    planExtensions(room, spawn, planState);
    planRoads(room, spawn, planState);
}

function findTowerRepairTarget(tower) {
    var damagedStructures = tower.room.find(FIND_STRUCTURES, {
        filter: function (structure) {
            if (structure.structureType === STRUCTURE_WALL) {
                return false;
            }

            if (structure.structureType === STRUCTURE_RAMPART) {
                return structure.my &&
                       structure.hits < RAMPART_REPAIR_TARGET;
            }

            return structure.hits < structure.hitsMax * TOWER_REPAIR_HITS_RATIO;
        }
    });

    return _.min(damagedStructures, function (structure) {
        return structure.hits / structure.hitsMax;
    });
}

function findEmergencyRampart(room) {
    var ramparts = room.find(FIND_MY_STRUCTURES, {
        filter: function (structure) {
            return structure.structureType === STRUCTURE_RAMPART &&
                   structure.hits < RAMPART_EMERGENCY_HITS;
        }
    });

    return _.min(ramparts, function (rampart) {
        return rampart.hits;
    });
}

function getHostileThreatScore(creep) {
    var threat = creep.getActiveBodyparts(HEAL) * 1000 +
                 creep.getActiveBodyparts(RANGED_ATTACK) * 100 +
                 creep.getActiveBodyparts(ATTACK) * 100 +
                 creep.getActiveBodyparts(WORK) * 10;
    var damageRatio = 1 - creep.hits / Math.max(1, creep.hitsMax);

    return threat + damageRatio;
}

function findTowerHostile(room) {
    var hostiles = room.find(FIND_HOSTILE_CREEPS);

    if (hostiles.length === 0) {
        return null;
    }

    return _.max(hostiles, getHostileThreatScore);
}

function reportHostiles(room, hostile) {
    if (!room.memory.defense) {
        room.memory.defense = {};
    }

    var defense = room.memory.defense;

    if (!hostile) {
        if (defense.active) {
            console.log('Defense ' + room.name + ': hostiles cleared');
        }
        defense.active = false;
        return;
    }

    var owner = hostile.owner ? hostile.owner.username : 'unknown';
    var message = 'Hostile ' + owner + ' detected in ' + room.name +
                  ' at (' + hostile.pos.x + ',' + hostile.pos.y + ')';

    if (!defense.lastLogTick ||
        Game.time - defense.lastLogTick >= HOSTILE_LOG_INTERVAL) {
        console.log('Defense ' + room.name + ': ' + message);
        defense.lastLogTick = Game.time;
    }

    if (!defense.active || !defense.lastNotifyTick ||
        Game.time - defense.lastNotifyTick >= HOSTILE_NOTIFY_INTERVAL) {
        Game.notify(message, 30);
        defense.lastNotifyTick = Game.time;
    }

    defense.active = true;
    defense.owner = owner;
    defense.lastSeenTick = Game.time;
}

function runTowers(room) {
    var hostile = findTowerHostile(room);
    reportHostiles(room, hostile);
    var towers = room.find(FIND_MY_STRUCTURES, {
        filter: function (structure) {
            return structure.structureType === STRUCTURE_TOWER;
        }
    });

    if (towers.length === 0) {
        return;
    }

    var injuredCreep = room.find(FIND_MY_CREEPS, {
        filter: function (creep) {
            return creep.hits < creep.hitsMax;
        }
    })[0];
    var emergencyRampart = findEmergencyRampart(room);

    for (var index = 0; index < towers.length; index++) {
        var tower = towers[index];

        if (hostile) {
            tower.attack(hostile);
        } else if (injuredCreep) {
            tower.heal(injuredCreep);
        } else if (emergencyRampart &&
                   tower.store[RESOURCE_ENERGY] >=
                   TOWER_DEFENSE_ENERGY_RESERVE) {
            tower.repair(emergencyRampart);
        } else if (tower.store[RESOURCE_ENERGY] >=
                   tower.store.getCapacity(RESOURCE_ENERGY) *
                   TOWER_REPAIR_ENERGY_RATIO) {
            var repairTarget = findTowerRepairTarget(tower);
            if (repairTarget && repairTarget.id) {
                tower.repair(repairTarget);
            }
        }
    }
}

function getRoomRoleCounts(room) {
    var counts = {};
    counts[ROLE_WORKER] = 0;
    counts[ROLE_HARVESTER] = 0;
    counts[ROLE_HAULER] = 0;
    counts[ROLE_BUILDER] = 0;
    counts[ROLE_UPGRADER] = 0;

    for (var name in Game.creeps) {
        var creep = Game.creeps[name];
        if (creep.room.name === room.name && counts[creep.memory.role] !== undefined) {
            counts[creep.memory.role]++;
        }
    }

    return counts;
}

function getEconomyStatus(room, counts) {
    var sourceContainers = getSourceContainers(room).length;

    if (counts[ROLE_WORKER] === 0 && counts[ROLE_HARVESTER] === 0) {
        return 'RECOVERY';
    }
    if (sourceContainers === 0) {
        return 'BOOTSTRAP';
    }
    if (room.storage) {
        return 'STORAGE-' + getEnergyBudget(room);
    }
    return 'CONTAINER';
}

function getNextMilestone(room) {
    if (room.controller.level < 6) {
        return 'RCL6 ' + room.controller.progress + '/' +
               room.controller.progressTotal;
    }

    if (!room.terminal) {
        return 'RCL6 terminal';
    }

    var links = room.find(FIND_MY_STRUCTURES, {
        filter: function (structure) {
            return structure.structureType === STRUCTURE_LINK;
        }
    }).length;
    if (links === 0) {
        return 'RCL6 core link';
    }

    if (room.storage &&
        room.storage.store[RESOURCE_ENERGY] < RCL6_STORAGE_TARGET) {
        return 'Reserve ' + room.storage.store[RESOURCE_ENERGY] + '/' +
               RCL6_STORAGE_TARGET;
    }

    return 'Remote mining ready';
}

function drawRoomStatus(room) {
    if (!room.controller || !room.controller.my) {
        return;
    }

    var counts = getRoomRoleCounts(room);
    var status = getEconomyStatus(room, counts);
    var storageEnergy = room.storage ? room.storage.store[RESOURCE_ENERGY] : 0;
    var siteCount = room.find(FIND_MY_CONSTRUCTION_SITES).length;
    var damagedRoads = room.find(FIND_STRUCTURES, {
        filter: function (structure) {
            return structure.structureType === STRUCTURE_ROAD &&
                   structure.hits < structure.hitsMax * MAINTENANCE_HITS_RATIO;
        }
    }).length;
    var criticalRoads = room.find(FIND_STRUCTURES, {
        filter: function (structure) {
            return structure.structureType === STRUCTURE_ROAD &&
                   structure.hits < structure.hitsMax *
                   CRITICAL_ROAD_HITS_RATIO;
        }
    }).length;
    var towerEnergy = _.sum(room.find(FIND_MY_STRUCTURES, {
        filter: function (structure) {
            return structure.structureType === STRUCTURE_TOWER;
        }
    }), function (tower) {
        return tower.store[RESOURCE_ENERGY];
    });
    var sourceBacklogs = _.map(getSourceContainers(room), function (pair) {
        return getSourceBacklog(pair);
    });
    var milestone = getNextMilestone(room);
    var lines = [
        AI_VERSION + ' | ' + status,
        'RCL ' + room.controller.level +
            ' ' + room.controller.progress + '/' + room.controller.progressTotal,
        'Energy ' + room.energyAvailable + '/' + room.energyCapacityAvailable,
        'Storage ' + storageEnergy + ' | Sites ' + siteCount,
        'Tower ' + towerEnergy + ' | Roads ' + damagedRoads +
            '/' + criticalRoads,
        'Backlog ' + sourceBacklogs.join('/'),
        milestone,
        'W' + counts[ROLE_WORKER] +
            ' H' + counts[ROLE_HARVESTER] +
            ' C' + counts[ROLE_HAULER] +
            ' B' + counts[ROLE_BUILDER] +
            ' U' + counts[ROLE_UPGRADER]
    ];

    for (var index = 0; index < lines.length; index++) {
        room.visual.text(lines[index], 1, 1 + index, {
            align: 'left',
            color: index === 0 ? '#00ffcc' : '#ffffff',
            font: 0.7,
            opacity: 0.8
        });
    }

    if (Game.time % ROOM_STATUS_LOG_INTERVAL === 0) {
        console.log(
            'Room ' + room.name + ': status=' + status +
            ', rcl=' + room.controller.level +
            ', energy=' + room.energyAvailable + '/' + room.energyCapacityAvailable +
            ', storage=' + storageEnergy +
            ', sites=' + siteCount +
            ', towerEnergy=' + towerEnergy +
            ', roads=' + damagedRoads + '/' + criticalRoads +
            ', backlog=' + sourceBacklogs.join('/') +
            ', milestone=' + milestone +
            ', roles=W' + counts[ROLE_WORKER] +
            '/H' + counts[ROLE_HARVESTER] +
            '/C' + counts[ROLE_HAULER] +
            '/B' + counts[ROLE_BUILDER] +
            '/U' + counts[ROLE_UPGRADER]
        );
    }
}

module.exports.loop = function () {
    reportVersion();
    clearDeadCreepMemory();
    spawnCreeps();

    for (var roomName in Game.rooms) {
        var room = Game.rooms[roomName];
        planRoom(room);
        runLinks(room);
        runTowers(room);
        drawRoomStatus(room);
    }

    for (var name in Game.creeps) {
        var creep = Game.creeps[name];
        if (creep.memory.role === ROLE_WORKER) {
            runWorker(creep);
        } else if (creep.memory.role === ROLE_HARVESTER) {
            runHarvester(creep);
        } else if (creep.memory.role === ROLE_HAULER) {
            runHauler(creep);
        } else if (creep.memory.role === ROLE_BUILDER) {
            runBuilder(creep);
        } else if (creep.memory.role === ROLE_UPGRADER) {
            runUpgrader(creep);
        }
    }
};
