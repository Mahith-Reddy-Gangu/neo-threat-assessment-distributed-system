// Initialize Socket.io connection
const socket = io();

// DOM Elements
const threatTableBody = document.getElementById('threatTableBody');
const canvas = document.getElementById('radarCanvas');
const ctx = canvas.getContext('2d');

const tpsCounter = document.getElementById('tps-counter');
const totalCount = document.getElementById('total-count');
const chaosButton = document.getElementById('chaosButton');

let currentThreats = [];
let currentSatellites = [];
let currentViewMode = 'NEO'; // NEO, KESSLER, FUSION
let explosions = [];
let destroyedEntities = new Set();

let currentRadarView = '2D';
let world;
let debrisData = [];
let impactRings = [];
let lastLabelsHash = '';
let focusedEntity = null;

function getHash(str) {
    if (!str) return Math.floor(Math.random() * 1000000);
    str = str.toString();
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = ((hash << 5) - hash) + str.charCodeAt(i);
        hash = hash & hash;
    }
    return Math.abs(hash);
}

// Initialize Globe.gl
function initGlobe() {
    const container = document.getElementById('globeViz');
    world = Globe()
      (container)
      .globeImageUrl('//unpkg.com/three-globe/example/img/earth-blue-marble.jpg')
      .pointOfView({ altitude: 2.5 })
      .backgroundColor('rgba(0,0,0,0)');

    world.controls().autoRotate = true;
    world.controls().autoRotateSpeed = 0.5;
    
    // Google Maps Click Listener for Debris
    world.onPointClick((point) => {
        if (point.isDebris) {
            const panel = document.getElementById('mapsPanel');
            const iframe = document.getElementById('mapsIframe');
            iframe.src = `https://maps.google.com/maps?q=${point.lat},${point.lng}&t=k&z=6&ie=UTF8&iwloc=&output=embed`;
            panel.classList.add('open');
        }
    });

    // Close Maps Panel listener
    document.getElementById('closeMapsBtn').addEventListener('click', () => {
        document.getElementById('mapsPanel').classList.remove('open');
        // Clear src after slide out
        setTimeout(() => {
            document.getElementById('mapsIframe').src = '';
        }, 400);
    });
}

// Impact Feed Logger
function logImpact(message) {
    if (currentRadarView !== '3D') return;

    const feed = document.getElementById('impactFeed');
    if (!feed) return;
    
    const alert = document.createElement('div');
    alert.className = 'impact-alert';
    alert.innerHTML = `[<span class="accent">💥 IMPACT</span>] ${message}`;
    
    feed.prepend(alert);
    
    // Auto remove after 5s
    setTimeout(() => {
        alert.style.opacity = '0';
        setTimeout(() => alert.remove(), 1000);
    }, 5000);
}

// View Toggles
document.querySelectorAll('.view-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
        document.querySelectorAll('.view-btn').forEach(b => b.classList.remove('active'));
        e.target.classList.add('active');
        currentRadarView = e.target.id.split('-')[1].toUpperCase();
        
        if (currentRadarView === '3D') {
            document.getElementById('radarCanvas').style.display = 'none';
            document.getElementById('globeViz').style.display = 'block';
            if (!world) {
                initGlobe();
            }
            // small delay to ensure DOM is updated before resizing
            setTimeout(() => {
                const container = document.getElementById('globeViz');
                if (world) {
                    world.width(container.clientWidth);
                    world.height(container.clientHeight);
                }
            }, 100);
            update3DGlobeData();
        } else {
            document.getElementById('globeViz').style.display = 'none';
            document.getElementById('radarCanvas').style.display = 'block';
        }
    });
});

function trigger3DImpact() {
    const impactLat = (Math.random() - 0.5) * 160;
    const impactLng = (Math.random() - 0.5) * 360;
    
    // Smoothly pan camera only if user is actively watching the globe
    if (world && currentRadarView === '3D') {
        world.pointOfView({ lat: impactLat, lng: impactLng, altitude: 1.5 }, 1000);
    }
    
    impactRings.push({
        lat: impactLat,
        lng: impactLng,
        maxR: 15,
        propagationSpeed: 5,
        repeatPeriod: 1000,
        startTime: performance.now(),
        life: 4000 // Ring lasts for 4 seconds
    });
    
    // Simulate surface-level radioactive fallout debris
    const debrisCount = Math.floor(Math.random() * 30) + 20;
    for (let i = 0; i < debrisCount; i++) {
        debrisData.push({
            isDebris: true,
            lat: impactLat + (Math.random() - 0.5) * 15,
            lng: impactLng + (Math.random() - 0.5) * 15,
            alt: 0.01, // Flat on the surface
            size: Math.random() * 1.5 + 0.5, 
            color: '#ef4444',
            startTime: performance.now(),
            life: Math.random() * 2000 + 3000
        });
    }
    
    if (world && currentRadarView === '3D') {
        update3DGlobeData();
    }
}

function update3DGlobeData() {
    if (!world || currentRadarView !== '3D') return;
    
    const now = performance.now();
    // Filter out old debris to PREVENT MEMORY LEAK and UI FREEZE
    debrisData = debrisData.filter(d => (now - d.startTime) < d.life);
    impactRings = impactRings.filter(r => (now - r.startTime) < r.life);

    world.ringsData(impactRings)
         .ringColor(() => '#ef4444')
         .ringMaxRadius('maxR')
         .ringPropagationSpeed('propagationSpeed')
         .ringRepeatPeriod('repeatPeriod');

    const searchInput = document.getElementById('searchInput');
    const searchQuery = searchInput ? searchInput.value.toLowerCase() : '';

    const getFiltered = (list) => {
        if (!searchQuery) return list;
        return list.filter(item => {
            const name = item.object_name || item.name || '';
            return name.toLowerCase().includes(searchQuery);
        });
    };

    const filteredThreats = getFiltered(currentThreats || []);
    const filteredSats = getFiltered(currentSatellites || []);

    const topSats = filteredSats.slice(0, 50);
    const bgSats = filteredSats.slice(50);

    const satPoints = (currentViewMode === 'KESSLER' || currentViewMode === 'FUSION') ? topSats.map(sat => {
        const hash = getHash(sat.observation_id);
        return {
            lat: (hash % 180) - 90, 
            lng: ((hash * 13) % 360) - 180,
            alt: 0.1, 
            size: 0.5,
            color: '#60a5fa',
            name: sat.object_name || 'SAT'
        };
    }) : [];

    const threatPoints = (currentViewMode === 'NEO' || currentViewMode === 'FUSION') ? filteredThreats.map(t => {
        const hash = getHash(t.id);
        const isFocused = focusedEntity && focusedEntity.id === t.id;
        return {
            lat: (hash % 180) - 90,
            lng: ((hash * 13) % 360) - 180,
            alt: 0.3 + ((hash % 100) / 200),
            size: isFocused ? 3.0 : (t.torino_scale >= 8 ? 1.5 : 1.0),
            color: isFocused ? '#ff69b4' : (t.torino_scale >= 8 ? '#ef4444' : '#4ade80'),
            name: t.name || t.id,
            isFocused: isFocused,
            data: t
        };
    }) : [];
    
    const labelsPayload = [...satPoints, ...threatPoints];
    const newHash = JSON.stringify(labelsPayload.map(p => p.name + p.size));

    if (newHash !== lastLabelsHash) {
        // Render Satellites and Asteroids as native floating dots
        // We only re-render if the payload changes, which permanently fixes the lag AND fixes the tooltip vanishing!
        world.labelsData(labelsPayload)
             .labelLat('lat')
             .labelLng('lng')
             .labelAltitude('alt')
             .labelDotRadius('size')
             .labelSize(0.5) // Restored visible 3D text!
             .labelText('name') 
             .labelLabel(d => {
                 if (d.isFocused && d.data) {
                     return `
                        <div style="background: rgba(255, 105, 180, 0.15); padding: 12px; border-radius: 6px; border: 1px solid #ff69b4; font-family: sans-serif; min-width: 200px; backdrop-filter: blur(4px);">
                            <strong style="color: #ff69b4; font-size: 16px; display: block; margin-bottom: 8px;">🎯 TARGET: ${d.name}</strong>
                            <div style="color: #f1f5f9; font-size: 13px; line-height: 1.5;">
                                <div><span style="color: #94a3b8">Torino Scale:</span> ${d.data.torino_scale}</div>
                                <div><span style="color: #94a3b8">Velocity:</span> ${parseFloat(d.data.velocity_kps).toFixed(2)} km/s</div>
                                <div><span style="color: #94a3b8">Energy:</span> ${parseFloat(d.data.kinetic_energy_mt).toFixed(2)} MT</div>
                                <div><span style="color: #94a3b8">Diameter:</span> ${parseFloat(d.data.diameter_max_km).toFixed(3)} km</div>
                            </div>
                        </div>
                     `;
                 }
                 return `
                    <div style="background: rgba(16, 22, 35, 0.9); padding: 8px 12px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.1); font-family: sans-serif;">
                        <strong style="color: ${d.color}; font-size: 14px;">${d.name}</strong>
                        <div style="color: #94a3b8; font-size: 12px; margin-top: 4px;">Alt: ${(d.alt * 2000).toFixed(0)} km</div>
                    </div>
                 `;
             }) 
             .labelColor('color')
             .labelResolution(4);
             
        lastLabelsHash = newHash;
    }

    // Render Debris and Background Satellites as points
    const bgSatData = (currentViewMode === 'KESSLER' || currentViewMode === 'FUSION') ? bgSats.map(sat => {
        const hash = getHash(sat.observation_id);
        return {
            lat: (hash % 180) - 90, 
            lng: ((hash * 13) % 360) - 180,
            alt: 0.1, 
            size: 0.2,
            color: 'rgba(96, 165, 250, 0.4)'
        };
    }) : [];

    world.pointsData([...debrisData, ...bgSatData])
         .pointAltitude('alt')
         .pointColor('color')
         .pointRadius('size');
}

// Setup Mode Toggles
document.querySelectorAll('.mode-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
        document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
        e.target.classList.add('active');
        currentViewMode = e.target.id.split('-')[1].toUpperCase();
        updateTable();
    });
});

// Handle window resize for canvas
function resizeCanvas() {
    const container = document.getElementById('view-container');
    if (!container) return;
    
    // Setup for 2D Canvas
    if (currentRadarView === '2D' && canvas) {
        canvas.width = container.clientWidth * window.devicePixelRatio;
        canvas.height = container.clientHeight * window.devicePixelRatio;
        ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
        canvas.style.width = container.clientWidth + 'px';
        canvas.style.height = container.clientHeight + 'px';
    }
    
    // Setup for 3D Globe
    if (currentRadarView === '3D' && world) {
        world.width(container.clientWidth);
        world.height(container.clientHeight);
    }
}

// Master ResizeObserver to keep canvas and globe perfectly bounded
const viewContainerObserver = new ResizeObserver(() => {
    resizeCanvas();
});
viewContainerObserver.observe(document.getElementById('view-container'));

window.addEventListener('resize', resizeCanvas);
// Initial trigger
setTimeout(resizeCanvas, 100);

// Colors based on Torino Scale
function getThreatColor(torinoScale) {
    if (torinoScale === 0) return '#22c55e'; // Green
    if (torinoScale === 1) return '#eab308'; // Yellow
    if (torinoScale >= 2 && torinoScale <= 4) return '#f97316'; // Orange
    return '#ef4444'; // Red (Critical)
}

// Update DOM Table
function updateTable() {
    threatTableBody.innerHTML = '';
    const searchInput = document.getElementById('searchInput');
    const searchQuery = searchInput ? searchInput.value.toLowerCase() : '';

    let displayList = [];
    if (currentViewMode === 'NEO') displayList = currentThreats;
    if (currentViewMode === 'KESSLER') displayList = currentSatellites;
    if (currentViewMode === 'FUSION') displayList = [...currentThreats, ...currentSatellites].slice(0, 40);

    // Apply Search Filter
    if (searchQuery) {
        displayList = displayList.filter(item => {
            const name = item.object_name || item.name || '';
            return name.toLowerCase().includes(searchQuery);
        });
    }

    displayList.forEach(item => {
        const isSatellite = item.norad_cat_id !== undefined;
        const tr = document.createElement('tr');
        
        if (isSatellite) {
            tr.innerHTML = `
                <td class="threat-name">${item.object_name}</td>
                <td><span class="threat-badge safe">LEO</span></td>
                <td>${parseFloat(item.altitude_km).toLocaleString(undefined, {maximumFractionDigits: 0})} km</td>
                <td>${parseFloat(item.velocity_kps).toFixed(2)}</td>
                <td>SAT</td>
            `;
        } else {
            const isCritical = item.torino_scale >= 8;
            const badgeClass = item.torino_scale === 0 ? 'safe' : (isCritical ? 'critical' : 'warning');
            
            tr.innerHTML = `
                <td class="threat-name">${item.name}</td>
                <td><span class="threat-badge ${badgeClass}">${item.torino_scale}</span></td>
                <td>${parseFloat(item.kinetic_energy_mt).toFixed(2)}</td>
                <td>${parseFloat(item.velocity_kps).toFixed(2)}</td>
                <td>${parseFloat(item.diameter_max_km).toFixed(3)}</td>
            `;
        }
        
        threatTableBody.appendChild(tr);
    });
}

// Canvas Rendering Pipeline
function drawRadar() {
    try {
        // Clear canvas
        const width = canvas.width / window.devicePixelRatio;
        const height = canvas.height / window.devicePixelRatio;
        ctx.clearRect(0, 0, width, height);

        const centerX = width / 2;
        const centerY = height / 2;
        const maxRadius = Math.min(centerX, centerY) - 20;

        // Draw Radar Rings
        ctx.strokeStyle = 'rgba(14, 165, 233, 0.15)';
        ctx.lineWidth = 1;
        for (let i = 1; i <= 4; i++) {
            ctx.beginPath();
            ctx.arc(centerX, centerY, (maxRadius / 4) * i, 0, Math.PI * 2);
            ctx.stroke();
        }

        // Draw Crosshairs
        ctx.beginPath();
        ctx.moveTo(centerX, centerY - maxRadius);
        ctx.lineTo(centerX, centerY + maxRadius);
        ctx.moveTo(centerX - maxRadius, centerY);
        ctx.lineTo(centerX + maxRadius, centerY);
        ctx.stroke();

        // Render NEO Threats
        const timeSec = performance.now() / 1000;
        let activeThreats = [];
        let activeSats = [];

        const searchInput = document.getElementById('searchInput');
        const searchQuery = searchInput ? searchInput.value.toLowerCase() : '';
        const getFiltered = (list) => {
            if (!searchQuery) return list;
            return list.filter(item => {
                const name = item.object_name || item.name || '';
                return name.toLowerCase().includes(searchQuery);
            });
        };

        const filteredThreats = getFiltered(currentThreats || []);
        const filteredSats = getFiltered(currentSatellites || []);

        // 1. Calculate Positions
        if (currentViewMode === 'NEO' || currentViewMode === 'FUSION') {
            filteredThreats.forEach((threat, index) => {
                if (destroyedEntities.has(threat.id)) return;

                const velocity = parseFloat(threat.velocity_kps) || 10;
                const angularVelocity = (velocity / 50); 
                const angle = index + (timeSec * angularVelocity);

                const missDistance = parseFloat(threat.miss_distance_km) || 75000000;
                let distance = (missDistance / 75000000) * maxRadius;
                distance = Math.max(10, Math.min(distance, maxRadius));

                let x = centerX + Math.cos(angle) * distance;
                let y = centerY + Math.sin(angle) * distance;

                activeThreats.push({ ...threat, x, y, scale: parseInt(threat.torino_scale) || 0 });
            });
        }

        if (currentViewMode === 'KESSLER' || currentViewMode === 'FUSION') {
            filteredSats.forEach((sat, index) => {
                if (destroyedEntities.has(sat.observation_id)) return;

                const velocity = parseFloat(sat.velocity_kps) || 7.5;
                const angularVelocity = (velocity / 15);
                const angle = index * 0.3 + (timeSec * angularVelocity);

                const altitude = parseFloat(sat.altitude_km) || 500;
                let distance = (altitude / 2000) * (maxRadius * 0.15) + 10;

                let x = centerX + Math.cos(angle) * distance;
                let y = centerY + Math.sin(angle) * distance;

                activeSats.push({ ...sat, x, y });
            });
        }

        // Filter destroyed
        activeThreats = activeThreats.filter(t => !destroyedEntities.has(t.id));
        activeSats = activeSats.filter(s => !destroyedEntities.has(s.observation_id));

        // 3. Render Pass
        activeThreats.forEach(t => {
            const dotRadius = t.scale > 0 ? 6 : 5; // Increased size for 2D radar
            ctx.beginPath();
            ctx.arc(t.x, t.y, dotRadius, 0, Math.PI * 2);
            ctx.fillStyle = t.scale > 0 ? '#ef4444' : '#4ade80';
            ctx.fill();

            if (t.scale > 0) {
                ctx.fillStyle = '#fff';
                ctx.font = '10px sans-serif';
                ctx.fillText(t.name || 'OBJ', t.x + 6, t.y + 3);
            }
        });

        activeSats.forEach(s => {
            ctx.beginPath();
            ctx.arc(s.x, s.y, 2, 0, Math.PI * 2);
            ctx.fillStyle = '#60a5fa';
            ctx.fill();
        });

        // 4. Render Explosions
        const now = performance.now();
        explosions = explosions.filter(exp => (now - exp.startTime) < exp.life);
        
        explosions.forEach(exp => {
            const age = now - exp.startTime;
            const progress = age / exp.life;
            const radius = 5 + (progress * 50); 
            const alpha = 1 - progress;
            
            ctx.beginPath();
            ctx.arc(exp.x, exp.y, radius, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(239, 68, 68, ${alpha})`;
            ctx.lineWidth = 2;
            ctx.stroke();
            
            ctx.beginPath();
            ctx.arc(exp.x, exp.y, 3, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
            ctx.fill();
        });
    } catch (e) {
        console.error("Radar Render Error: ", e);
    }

    // 60FPS Animation Loop
    requestAnimationFrame(drawRadar);
}

// Start Animation Loop
requestAnimationFrame(drawRadar);

// Choreographed Cinematic Collision for DEFCON Demo
setInterval(() => {
    const isChaosActive = chaosButton.classList.contains('active');
    // Only trigger a collision rarely (e.g. every 12 seconds), and only when visually impactful
    if (isChaosActive && currentViewMode === 'FUSION' && currentRadarView === '3D') {
        const threat = currentThreats.find(t => t.torino_scale >= 8 && !destroyedEntities.has(t.id));
        const sat = currentSatellites.find(s => !destroyedEntities.has(s.observation_id));
        
        if (threat && sat) {
            destroyedEntities.add(threat.id);
            destroyedEntities.add(sat.observation_id);
            logImpact(`Asteroid (${threat.name || threat.id}) destroyed Satellite (${sat.observation_id.toString().substring(0, 8)})`);
            
            // Pan camera to the collision event
            const hash = getHash(sat.observation_id);
            const lat = (hash % 180) - 90;
            const lng = ((hash * 13) % 360) - 180;
            
            if (world) {
                world.pointOfView({ lat, lng, altitude: 1.5 }, 1000);
            }
            
            // Trigger 3D explosion effects specifically at these coordinates
            setTimeout(() => trigger3DImpact(), 1000); // Trigger right as camera finishes panning
        }
    }
}, 15000);

// Listen for WebSocket Events
socket.on('threats_update', (data) => {
    console.log('Received telemetry update');
    currentThreats = data.threats || [];
    currentSatellites = data.satellites || [];
    
    updateTable();
    update3DGlobeData();
    
    // Update Metrics
    tpsCounter.textContent = data.tps;
    totalCount.textContent = data.total.toLocaleString();
    
    // Add visual spike class if TPS is high
    if (data.tps > 50) {
        tpsCounter.style.color = '#ef4444';
        tpsCounter.style.textShadow = '0 0 10px rgba(239, 68, 68, 0.8)';
    } else {
        tpsCounter.style.color = '';
        tpsCounter.style.textShadow = '';
    }
});

// Setup Search Listener and Autocomplete
const searchInputElement = document.getElementById('searchInput');
const searchDropdown = document.getElementById('searchDropdown');

if (searchInputElement) {
    searchInputElement.addEventListener('input', (e) => {
        updateTable();
        const query = e.target.value.toLowerCase();
        
        // Populate dropdown
        if (searchDropdown) {
            searchDropdown.innerHTML = '';
            if (query.length === 0) {
                searchDropdown.style.display = 'none';
                focusedEntity = null;
                if (currentRadarView === '3D') update3DGlobeData();
                return;
            }

            let combined = [];
            if (currentViewMode === 'NEO') combined = currentThreats;
            if (currentViewMode === 'KESSLER') combined = currentSatellites;
            if (currentViewMode === 'FUSION') combined = [...currentThreats, ...currentSatellites];

            const matches = combined.filter(item => {
                const name = item.object_name || item.name || '';
                return name.toLowerCase().includes(query);
            }).slice(0, 8);

            if (matches.length > 0) {
                searchDropdown.style.display = 'block';
                matches.forEach(match => {
                    const isSat = match.norad_cat_id !== undefined;
                    const name = match.object_name || match.name;
                    const type = isSat ? 'SAT' : 'NEO';
                    
                    const div = document.createElement('div');
                    div.className = 'search-dropdown-item';
                    div.innerHTML = `<span>${name}</span> <span class="badge ${isSat ? '' : (match.torino_scale >= 8 ? 'red' : '')}">${type}</span>`;
                    
                    div.onclick = () => {
                        focusedEntity = match;
                        searchInputElement.value = name;
                        searchDropdown.style.display = 'none';
                        updateTable();
                        
                        // Switch to 3D if not already
                        if (currentRadarView !== '3D') {
                            document.getElementById('view-3d').click();
                        }
                        
                        focusOnEntity(match);
                    };
                    searchDropdown.appendChild(div);
                });
            } else {
                searchDropdown.style.display = 'none';
            }
        }
    });

    // Hide dropdown on click outside
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.search-container') && searchDropdown) {
            searchDropdown.style.display = 'none';
        }
    });
}

function focusOnEntity(entity) {
    if (!world) return;
    
    const hash = getHash(entity.id || entity.observation_id);
    const lat = (hash % 180) - 90;
    const lng = ((hash * 13) % 360) - 180;
    const alt = entity.id ? 0.3 + ((hash % 100) / 200) : 0.1;

    world.pointOfView({ lat, lng, altitude: alt + 0.8 }, 1500);
    
    // Force re-render to apply pink highlight
    lastLabelsHash = '';
    update3DGlobeData();
}

// Chaos Mode Toggle
chaosButton.addEventListener('click', async () => {
    try {
        const response = await fetch('http://localhost:4000/api/chaos', {
            method: 'POST'
        });
        const result = await response.json();
        
        if (result.chaosMode) {
            chaosButton.classList.add('active');
            chaosButton.textContent = 'RESTORE NORMALCY';
            
            // Tell dashboard server to show mock data
            await fetch('/api/chaosOn', { method: 'POST' });
        } else {
            chaosButton.classList.remove('active');
            chaosButton.textContent = 'DEFCON 1: CHAOS DEMO';
            
            // Clean up the mock data from the DB so real NASA data shows again
            await fetch('/api/cleanup', { method: 'POST' });

            // INSTANTLY clear visual state to restore normalcy
            debrisData = [];
            impactRings = [];
            explosions = [];
            destroyedEntities.clear();
            if (world && currentRadarView === '3D') {
                world.ringsData([]);
                update3DGlobeData();
            }
        }
    } catch (err) {
        console.error('Failed to trigger chaos mode', err);
        alert('Make sure your Ingestion Service is running and configured correctly!');
    }
});
