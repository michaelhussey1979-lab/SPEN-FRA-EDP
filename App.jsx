import React, { useState, useEffect, useMemo, useRef } from 'react';
import { initializeApp } from 'firebase/app';
import { 
    getAuth, 
    signInAnonymously, 
    onAuthStateChanged,
    signInWithCustomToken
} from 'firebase/auth';
import { 
    getFirestore, 
    collection, 
    doc, 
    addDoc, 
    setDoc,
    onSnapshot, 
    query,
    deleteDoc,
    updateDoc,
    writeBatch,
    serverTimestamp
} from 'firebase/firestore';
import { setLogLevel } from "firebase/app";
// Note: react-leaflet and leaflet imports are removed as they will be loaded dynamically.

// --- Firebase Configuration ---
const firebaseConfig = typeof __firebase_config !== 'undefined' ? JSON.parse(__firebase_config) : {
    apiKey: "YOUR_API_KEY",
    authDomain: "YOUR_AUTH_DOMAIN",
    projectId: "YOUR_PROJECT_ID",
    storageBucket: "YOUR_STORAGE_BUCKET",
    messagingSenderId: "YOUR_MESSAGING_SENDER_ID",
    appId: "YOUR_APP_ID"
};

// --- Constants ---
const SUBSTATION_TYPES = ['Building Only', 'Site Only', 'LV Only', 'Secondary', 'Primary', 'Grid', 'Transmission'];
const STATUSES = ['Unassigned', 'Assigned', 'Site Works Complete', 'No Access', 'Completed', 'No Longer Required'];
const SCENARIOS = ['Scenario 1', 'Scenario 2', 'Scenario 3', 'Scenario 4', 'Scenario 5', 'Scenario 6', 'Scenario 7', 'Scenario 8', 'Scenario 9', 'Scenario 10'];
const COMPETENCE_LEVELS = ['Non-Foundation', 'Foundation', 'Intermediate', 'Expert'];
const SPEN_AUTHORISATIONS = ['None', 'In Training', 'Authorised Person', 'Competent Person'];
const COMPETENCE_MAP = { 'Non-Foundation': 0, 'Foundation': 1, 'Intermediate': 2, 'Expert': 3 };
const ITEMS_PER_PAGE = 100;

// --- Map Pin Colors ---
const MAP_PIN_COLORS = { 
    'Unassigned': '#9CA3AF', // Gray
    'Assigned': '#3B82F6', // Blue
    'Site Works Complete': '#22C55E', // Green
    'No Access': '#F97316', // Orange
    'Completed': '#8B5CF6', // Purple
    'No Longer Required': '#1F2937' // Black
};

// --- Helper Components ---
const Modal = ({ isOpen, onClose, children, title }) => {
    if (!isOpen) return null;
    return (
        <div className="fixed inset-0 bg-black bg-opacity-70 flex justify-center items-center z-50">
            <div className="bg-gray-800 rounded-lg shadow-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto p-6">
                <div className="flex justify-between items-center border-b border-gray-700 pb-3 mb-4">
                    <h2 className="text-2xl font-semibold text-cyan-400">{title}</h2>
                    <button onClick={onClose} className="text-gray-400 hover:text-white text-2xl">&times;</button>
                </div>
                {children}
            </div>
        </div>
    );
};

const StatsCard = ({ title, value, color }) => (
    <div className={`bg-gray-800 p-6 rounded-lg shadow-lg border-l-4 ${color}`}>
        <h3 className="text-gray-400 text-md font-semibold">{title}</h3>
        <p className="text-3xl font-bold mt-2">{value}</p>
    </div>
);

// --- Tab Components ---

const DashboardTab = ({ sites, setMapEditingSite, getUserNameById, librariesLoaded }) => {
    const mapRef = useRef(null);
    const markersRef = useRef({});
    const mapInstanceRef = useRef(null);

    const stats = useMemo(() => {
        const activeSites = sites.filter(site => !site.archived);
        return {
            unassigned: activeSites.filter(s => s.status === 'Unassigned').length,
            assigned: activeSites.filter(s => s.status === 'Assigned').length,
            completed: activeSites.filter(s => s.status === 'Completed').length,
            reportsToReview: activeSites.filter(s => s.status === 'Site Works Complete').length,
        };
    }, [sites]);

    const getPinIcon = (status) => {
        if (!window.L) return null;
        const color = MAP_PIN_COLORS[status] || '#71717A';
        const html = `<div style="background-color: ${color}; width: 20px; height: 20px; border-radius: 50% 50% 50% 0; transform: rotate(-45deg); border: 2px solid #FFFFFF; box-shadow: 0 0 5px rgba(0,0,0,0.5);"></div>`;
        return window.L.divIcon({
            html: html, className: 'custom-pin-icon', iconSize: [24, 24],
            iconAnchor: [0, 24], popupAnchor: [12, -26]
        });
    };
    
    useEffect(() => {
        if (librariesLoaded && mapRef.current && !mapInstanceRef.current) {
            const L = window.L;
            const map = L.map(mapRef.current).setView([53.4808, -2.2426], 6);
            
            const satelliteLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { attribution: '&copy; Esri' });
            const labelsLayer = L.tileLayer('https://{s}.basemaps.cartocdn.com/light_only_labels/{z}/{x}/{y}{r}.png', { attribution: '&copy; CartoDB', pane: 'labels' });
            const streetLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; OpenStreetMap contributors' });
            
            const hybridLayer = L.layerGroup([satelliteLayer, labelsLayer]);
            
            map.createPane('labels');
            map.getPane('labels').style.zIndex = 650;
            map.getPane('labels').style.pointerEvents = 'none';

            const baseMaps = { "Hybrid View": hybridLayer, "Street View": streetLayer };
            L.control.layers(baseMaps).addTo(map);
            hybridLayer.addTo(map);

            mapInstanceRef.current = map;
        }
    }, [librariesLoaded]);

    useEffect(() => {
        if (librariesLoaded && mapInstanceRef.current) {
            const L = window.L;
            const map = mapInstanceRef.current;
            const sitesWithCoords = sites.filter(site => site.latitude && site.longitude && !site.archived);

            Object.keys(markersRef.current).forEach(siteId => {
                if (!sitesWithCoords.some(s => s.id === siteId)) {
                    map.removeLayer(markersRef.current[siteId]);
                    delete markersRef.current[siteId];
                }
            });

            sitesWithCoords.forEach(site => {
                const popupContent = `<div class="text-gray-800"><h3 class="font-bold text-lg">${site.name}</h3><p><strong>Status:</strong> ${site.status}</p><p><strong>Assigned To:</strong> ${getUserNameById(site.assignedTo)}</p><button id="edit-btn-${site.id}" class="mt-2 w-full bg-cyan-600 text-white text-sm font-bold py-1 px-2 rounded hover:bg-cyan-700">Edit Site</button></div>`;

                if (markersRef.current[site.id]) {
                    markersRef.current[site.id].setLatLng([parseFloat(site.latitude), parseFloat(site.longitude)]).setIcon(getPinIcon(site.status)).setPopupContent(popupContent);
                } else {
                    const marker = L.marker([parseFloat(site.latitude), parseFloat(site.longitude)], { icon: getPinIcon(site.status) }).addTo(map).bindPopup(popupContent);
                    markersRef.current[site.id] = marker;
                }
                markersRef.current[site.id].options.siteId = site.id;
            });

            map.on('popupopen', (e) => {
                const siteId = e.popup._source.options.siteId;
                const btn = document.getElementById(`edit-btn-${siteId}`);
                if(btn) {
                    btn.onclick = () => {
                        const siteToEdit = sites.find(s => s.id === siteId);
                        if (siteToEdit) { setMapEditingSite(siteToEdit); }
                    };
                }
            });
        }
    }, [sites, librariesLoaded, getUserNameById, setMapEditingSite]);

    if (!librariesLoaded) {
        return <div className="flex justify-center items-center h-full">Loading Map...</div>;
    }

    return (
        <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
                <StatsCard title="Sites Unassigned" value={stats.unassigned} color="border-gray-500" />
                <StatsCard title="Sites Assigned" value={stats.assigned} color="border-blue-500" />
                <StatsCard title="Sites Completed" value={stats.completed} color="border-purple-500" />
                <StatsCard title="Reports to Review" value={stats.reportsToReview} color="border-green-500" />
            </div>
            <div ref={mapRef} className="h-[70vh] w-full bg-gray-800 rounded-lg shadow-lg overflow-hidden" />
        </div>
    );
};


const SitesTab = ({ 
    filteredSites, paginatedSites, users, scenarios, setEditingSite, getUserNameById, 
    setAddSiteModalOpen, setMassUploadModalOpen, selectedSites, handleSelectSite, 
    handleSelectAll, handleDeleteSelected, handleToggleSiteStatus, handleGenerateCSV, 
    handleExportSites, searchTerm, setSearchTerm, statusFilter, setStatusFilter, 
    currentPage, totalPages, handlePageChange
}) => {
    const headerCheckboxRef = useRef();
    const isAllSelected = filteredSites.length > 0 && selectedSites.size === filteredSites.length;

    useEffect(() => {
        if (headerCheckboxRef.current) {
            headerCheckboxRef.current.indeterminate = selectedSites.size > 0 && selectedSites.size < filteredSites.length;
        }
    }, [selectedSites, filteredSites]);
    
    return (
        <div>
            <div className="bg-gray-800 p-4 rounded-lg shadow-lg mb-6 flex items-center space-x-4">
                <input type="text" placeholder="Search by Site Name or ENID..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} className="w-1/2 bg-gray-700 text-white p-2 rounded focus:outline-none focus:ring-2 focus:ring-cyan-500"/>
                <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="w-1/2 bg-gray-700 text-white p-2 rounded focus:outline-none focus:ring-2 focus:ring-cyan-500">
                    <option value="">Filter by Status (All)</option>
                    {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
            </div>
            <div className="bg-gray-800 p-4 rounded-lg shadow-lg overflow-x-auto">
                <table className="w-full text-left">
                    <thead>
                        <tr className="border-b border-gray-700">
                            <th className="p-3 w-4"><input type="checkbox" ref={headerCheckboxRef} checked={isAllSelected} onChange={() => handleSelectAll(!isAllSelected)} className="bg-gray-900" /></th>
                            {['Site Name', 'ENID', 'Region', 'Substation Type', 'Status', 'Scenario', 'Assigned To', 'Date', 'Report', 'Completed', 'Archived'].map(h => <th key={h} className="p-3">{h}</th>)}
                        </tr>
                    </thead>
                    <tbody>
                        {paginatedSites.map(site => (
                            <tr key={site.id} className={`border-b border-gray-700 ${site.archived ? 'opacity-50 bg-gray-900' : 'hover:bg-gray-700/50'}`}>
                                <td className="p-3"><input type="checkbox" checked={selectedSites.has(site.id)} onChange={() => handleSelectSite(site.id)} className="bg-gray-900" /></td>
                                <td className="p-3"><button onClick={() => setEditingSite(site)} className="text-cyan-400 hover:underline">{site.name}</button></td>
                                <td className="p-3">{site.enid}</td>
                                <td className="p-3">{site.region}</td>
                                <td className="p-3">{site.substationType}</td>
                                <td className="p-3">{site.status}</td>
                                <td className="p-3">{site.scenario}</td>
                                <td className="p-3">{getUserNameById(site.assignedTo)}</td>
                                <td className="p-3">{site.assessmentDate}</td>
                                <td className="p-3">{site.reportUploaded ? 'Yes' : 'No'}</td>
                                <td className="p-3 text-center"><input type="checkbox" checked={site.completed || false} onChange={(e) => handleToggleSiteStatus(site.id, 'completed', e.target.checked)} /></td>
                                <td className="p-3 text-center"><input type="checkbox" checked={site.archived || false} onChange={(e) => handleToggleSiteStatus(site.id, 'archived', e.target.checked)} /></td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <div className="flex justify-center items-center mt-6 space-x-4 text-gray-300">
                <button onClick={() => handlePageChange(currentPage - 1)} disabled={currentPage === 1} className="font-bold py-2 px-4 rounded disabled:opacity-50 disabled:cursor-not-allowed">Previous</button>
                <span>Page</span>
                <input type="number" value={currentPage} onChange={(e) => handlePageChange(Number(e.target.value))} className="w-16 text-center bg-gray-700 rounded p-1" min="1" max={totalPages}/>
                <span>of {totalPages}</span>
                <button onClick={() => handlePageChange(currentPage + 1)} disabled={currentPage === totalPages} className="font-bold py-2 px-4 rounded disabled:opacity-50 disabled:cursor-not-allowed">Next</button>
            </div>
            <div className="flex justify-start items-center mt-6 space-x-4 border-t border-gray-700 pt-6">
                 <button onClick={() => setAddSiteModalOpen(true)} className="bg-cyan-600 hover:bg-cyan-700 text-white font-bold py-2 px-4 rounded transition duration-300">Add Site Manually</button>
                <button onClick={() => setMassUploadModalOpen(true)} className="bg-gray-600 hover:bg-gray-700 text-white font-bold py-2 px-4 rounded transition duration-300">Mass Upload Sites</button>
                 <button onClick={handleDeleteSelected} className="bg-red-600 hover:bg-red-700 text-white font-bold py-2 px-4 rounded transition duration-300 disabled:bg-red-900 disabled:cursor-not-allowed" disabled={selectedSites.size === 0}>Delete Selected ({selectedSites.size})</button>
                <button onClick={handleGenerateCSV} className="bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded transition duration-300">Generate CSV Template</button>
                <button onClick={handleExportSites} className="bg-teal-600 hover:bg-teal-700 text-white font-bold py-2 px-4 rounded transition duration-300">Export to Excel</button>
            </div>
        </div>
    );
};

const AssessorsTab = ({ users, sites, handleAddAssessor, handleUpdateAssessor, handleDeleteAssessor, handleExportAssignedSites, handleProcessAssessorCSV, handleGenerateRoute }) => {
    const [isAddModalOpen, setAddModalOpen] = useState(false);
    const [editingAssessor, setEditingAssessor] = useState(null);
    const [newAssessor, setNewAssessor] = useState({ name: '', location: '', longitude: '', latitude: '', spenAuthorisation: SPEN_AUTHORISATIONS[0], spenAuthorisationExpiry: '', competenceLevel: COMPETENCE_LEVELS[0] });
    const [isImportModalOpen, setImportModalOpen] = useState(false);
    const [assessorForImport, setAssessorForImport] = useState(null);
    const [uploadingFile, setUploadingFile] = useState(null);
    const [isUploading, setIsUploading] = useState(false);
    const [uploadMessage, setUploadMessage] = useState('');

    const onAdd = (assessorData) => {
        handleAddAssessor(assessorData);
        setNewAssessor({ name: '', location: '', longitude: '', latitude: '', spenAuthorisation: SPEN_AUTHORISATIONS[0], spenAuthorisationExpiry: '', competenceLevel: COMPETENCE_LEVELS[0] });
        setAddModalOpen(false);
    };

    const onUpdate = (assessor) => {
        handleUpdateAssessor(assessor);
        setEditingAssessor(null);
    };
    
    const openImportModal = (assessor) => {
        setAssessorForImport(assessor);
        setImportModalOpen(true);
    };
    
    const onProcessImport = () => {
        handleProcessAssessorCSV(uploadingFile, setUploadMessage, setIsUploading, () => {
            setImportModalOpen(false);
            setUploadMessage('');
            setUploadingFile(null);
        });
    };

    return (
        <div>
            <div className="bg-gray-800 p-4 rounded-lg shadow-lg overflow-x-auto">
                <table className="w-full text-left">
                    <thead>
                        <tr className="border-b border-gray-700">
                            {['Name', 'Location', 'SPEN Auth', 'Expiry', 'Competence', 'Actions'].map(h => <th key={h} className="p-3">{h}</th>)}
                        </tr>
                    </thead>
                    <tbody>
                        {users.map(user => (
                            <tr key={user.id} className="border-b border-gray-700 hover:bg-gray-700/50">
                                <td className="p-3">{user.name}</td>
                                <td className="p-3">{user.location}</td>
                                <td className="p-3">{user.spenAuthorisation}</td>
                                <td className="p-3">{user.spenAuthorisationExpiry}</td>
                                <td className="p-3">{user.competenceLevel}</td>
                                <td className="p-3 text-right space-x-2">
                                    <button onClick={() => setEditingAssessor(user)} className="text-cyan-400 hover:underline text-sm">Edit</button>
                                    <button onClick={() => handleDeleteAssessor(user.id)} className="text-red-500 hover:text-red-400 text-sm">Delete</button>
                                    <button onClick={() => handleExportAssignedSites(user.id)} className="text-green-500 hover:text-green-400 text-sm">Export CSV</button>
                                    <button onClick={() => openImportModal(user)} className="text-teal-500 hover:text-teal-400 text-sm">Import CSV</button>
                                    <button onClick={() => handleGenerateRoute(user.id)} className="text-blue-500 hover:text-blue-400 text-sm">Generate Route</button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <div className="flex justify-start items-center mt-6 space-x-4 border-t border-gray-700 pt-6">
                <button onClick={() => setAddModalOpen(true)} className="bg-cyan-600 hover:bg-cyan-700 text-white font-bold py-2 px-4 rounded transition duration-300">Add Assessor</button>
            </div>

            <Modal isOpen={isAddModalOpen || !!editingAssessor} onClose={() => { setAddModalOpen(false); setEditingAssessor(null); }} title={editingAssessor ? 'Edit Assessor' : 'Add New Assessor'}>
                <AssessorForm initialData={editingAssessor || newAssessor} onSave={editingAssessor ? onUpdate : onAdd} />
            </Modal>
            
            <Modal isOpen={isImportModalOpen} onClose={() => {setImportModalOpen(false); setUploadMessage(''); setUploadingFile(null);}}>
                <p className="text-gray-300">Import amended site data for {assessorForImport?.name}.</p>
                <div className="mt-6">
                     <input type="file" accept=".csv" onChange={(e) => setUploadingFile(e.target.files[0])} className="w-full bg-gray-700 text-white p-3 rounded mb-4" />
                     <button onClick={onProcessImport} disabled={!uploadingFile || isUploading} className="w-full bg-cyan-600 hover:bg-cyan-700 text-white font-bold py-3 px-4 rounded disabled:bg-cyan-900 disabled:cursor-not-allowed">
                        {isUploading ? 'Updating...' : 'Upload and Update Sites'}
                     </button>
                     {uploadMessage && <p className="mt-4 text-center text-gray-300">{uploadMessage}</p>}
                </div>
            </Modal>
        </div>
    );
};

const AssessorForm = ({ initialData, onSave }) => {
    const [assessor, setAssessor] = useState(initialData);
    
    useEffect(() => {
        setAssessor(initialData);
    }, [initialData]);

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <input placeholder="Name" value={assessor.name} onChange={e => setAssessor({...assessor, name: e.target.value})} className="bg-gray-700 p-2 rounded" />
                <input placeholder="Location" value={assessor.location} onChange={e => setAssessor({...assessor, location: e.target.value})} className="bg-gray-700 p-2 rounded" />
                <input placeholder="Longitude" value={assessor.longitude} onChange={e => setAssessor({...assessor, longitude: e.target.value})} className="bg-gray-700 p-2 rounded" />
                <input placeholder="Latitude" value={assessor.latitude} onChange={e => setAssessor({...assessor, latitude: e.target.value})} className="bg-gray-700 p-2 rounded" />
                <select value={assessor.spenAuthorisation} onChange={e => setAssessor({...assessor, spenAuthorisation: e.target.value})} className="bg-gray-700 p-2 rounded">
                    {SPEN_AUTHORISATIONS.map(level => <option key={level} value={level}>{level}</option>)}
                </select>
                <input type="date" value={assessor.spenAuthorisationExpiry} onChange={e => setAssessor({...assessor, spenAuthorisationExpiry: e.target.value})} className="bg-gray-700 p-2 rounded" />
                <select value={assessor.competenceLevel} onChange={e => setAssessor({...assessor, competenceLevel: e.target.value})} className="bg-gray-700 p-2 rounded md:col-span-2">
                    {COMPETENCE_LEVELS.map(level => <option key={level} value={level}>{level}</option>)}
                </select>
            </div>
            <div className="mt-6 flex justify-end">
                <button onClick={() => onSave(assessor)} className="bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded">Save</button>
            </div>
        </div>
    );
};


const ScenariosTab = ({ scenarios, handleUpdateScenario }) => {
    const [editingScenario, setEditingScenario] = useState(null);
    const [currentScenario, setCurrentScenario] = useState(null);

    useEffect(() => {
        if (editingScenario) {
            setCurrentScenario({...editingScenario});
        }
    }, [editingScenario]);

    const onSave = () => {
        handleUpdateScenario(currentScenario);
        setEditingScenario(null);
    };

    return (
        <div>
            <div className="bg-gray-800 p-4 rounded-lg shadow-lg overflow-x-auto">
                <table className="w-full text-left">
                    <thead>
                        <tr className="border-b border-gray-700">
                            <th className="p-3">Scenario</th>
                            <th className="p-3">Description</th>
                            <th className="p-3">Minimum Competence Level</th>
                        </tr>
                    </thead>
                    <tbody>
                        {scenarios.map(scenario => (
                            <tr key={scenario.id} className="border-b border-gray-700 hover:bg-gray-700/50">
                                <td className="p-3"><button onClick={() => setEditingScenario(scenario)} className="text-cyan-400 hover:underline">{scenario.name}</button></td>
                                <td className="p-3">{scenario.description}</td>
                                <td className="p-3">{scenario.minCompetence}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            <Modal isOpen={!!editingScenario} onClose={() => setEditingScenario(null)} title={`Edit Scenario: ${currentScenario?.name}`}>
                {currentScenario && (
                    <div className="space-y-4">
                        <textarea placeholder="Description" value={currentScenario.description} onChange={e => setCurrentScenario({...currentScenario, description: e.target.value})} className="w-full bg-gray-700 p-2 rounded h-24"></textarea>
                        <select value={currentScenario.minCompetence} onChange={e => setCurrentScenario({...currentScenario, minCompetence: e.target.value})} className="w-full bg-gray-700 p-2 rounded">
                            {COMPETENCE_LEVELS.map(level => <option key={level} value={level}>{level}</option>)}
                        </select>
                        <div className="mt-6 flex justify-end">
                            <button onClick={onSave} className="bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded">Save Changes</button>
                        </div>
                    </div>
                )}
            </Modal>
        </div>
    );
};

const MapEditPanel = ({ site, onSave, onClose, users, scenarios }) => {
    const [currentSite, setCurrentSite] = useState(null);
    
    useEffect(() => {
        if (site) {
            setCurrentSite(site);
        }
    }, [site]);

    const competentEngineers = useMemo(() => {
        if (!currentSite || !scenarios.length || !users.length) return [];
        const scenario = scenarios.find(s => s.name === currentSite.scenario);
        if (!scenario) return users;
        const requiredLevel = COMPETENCE_MAP[scenario.minCompetence];
        return users.filter(user => (COMPETENCE_MAP[user.competenceLevel] ?? 0) >= requiredLevel);
    }, [currentSite, scenarios, users]);


    if (!currentSite) return null;

    return (
        <div className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-gray-800 rounded-lg shadow-2xl w-full max-w-md z-[1000] border border-cyan-500">
            <div className="p-6">
                <div className="flex justify-between items-center border-b border-gray-700 pb-3 mb-4">
                    <h2 className="text-xl font-semibold text-cyan-400">Quick Edit: {currentSite.name}</h2>
                    <button onClick={onClose} className="text-gray-400 hover:text-white text-2xl">&times;</button>
                </div>
                <div className="space-y-4">
                    <div>
                        <label className="block text-sm font-medium text-gray-300">Status</label>
                        <select value={currentSite.status} onChange={e => setCurrentSite({...currentSite, status: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1">
                            {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
                        </select>
                    </div>
                     <div>
                        <label className="block text-sm font-medium text-gray-300">Assigned To</label>
                        <select value={currentSite.assignedTo} onChange={e => setCurrentSite({...currentSite, assignedTo: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1">
                            <option value="">Assign To...</option>
                            {competentEngineers.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-gray-300">Site Notes</label>
                        <textarea placeholder="Site Notes" value={currentSite.siteNotes || ''} onChange={e => setCurrentSite({...currentSite, siteNotes: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1 h-20"></textarea>
                    </div>
                </div>
                <div className="mt-6 flex justify-end">
                    <button onClick={() => onSave(currentSite)} className="bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded">Save Changes</button>
                </div>
            </div>
        </div>
    );
};


// --- Main App Component ---
const App = () => {
    const [db, setDb] = useState(null);
    const [auth, setAuth] = useState(null);
    const [userId, setUserId] = useState(null);
    const [loading, setLoading] = useState(true);
    const [activeTab, setActiveTab] = useState('dashboard');
    const [librariesLoaded, setLibrariesLoaded] = useState(false);

    const [sites, setSites] = useState([]);
    const [users, setUsers] = useState([]);
    const [scenarios, setScenarios] = useState(
        Array.from({ length: 10 }, (_, i) => ({
            id: i + 1,
            name: `Scenario ${i + 1}`,
            description: `This is the default description for Scenario ${i + 1}.`,
            minCompetence: 'Non-Foundation',
        }))
    );
    
    const [isAddSiteModalOpen, setAddSiteModalOpen] = useState(false);
    const [isMassUploadModalOpen, setMassUploadModalOpen] = useState(false);
    
    const [editingSite, setEditingSite] = useState(null);
    const [currentEditingSite, setCurrentEditingSite] = useState(null);
    const [mapEditingSite, setMapEditingSite] = useState(null);

    const [selectedSites, setSelectedSites] = useState(new Set());
    
    const [searchTerm, setSearchTerm] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const [currentPage, setCurrentPage] = useState(1);

    const [newSite, setNewSite] = useState({
        name: '', enid: '', region: '', substationType: SUBSTATION_TYPES[0], status: STATUSES[0],
        scenario: SCENARIOS[0], assignedTo: '', assessmentDate: '', reportUploaded: false,
        completed: false, postcode: '', longitude: '', latitude: '',
        imageryReceived: false, siteNotes: '', accessIssues: '', projectSupportNotes: '', archived: false
    });
    
    const [uploadingFile, setUploadingFile] = useState(null);
    const [isUploading, setIsUploading] = useState(false);
    const [uploadMessage, setUploadMessage] = useState('');
    const [isCompetencyErrorModalOpen, setCompetencyErrorModalOpen] = useState(false);


    const appId = typeof __app_id !== 'undefined' ? __app_id : 'default-app-id';

    useEffect(() => {
        const cssLink = document.createElement('link');
        cssLink.rel = 'stylesheet';
        cssLink.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
        document.head.appendChild(cssLink);

        const papaScript = document.createElement('script');
        papaScript.src = 'https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.3.2/papaparse.min.js';
        papaScript.async = true;
        document.body.appendChild(papaScript);
        
        const leafletScript = document.createElement('script');
        leafletScript.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
        leafletScript.async = true;
        leafletScript.onload = () => { setLibrariesLoaded(true); };
        document.body.appendChild(leafletScript);

        setLogLevel('debug');
        const app = initializeApp(firebaseConfig);
        const authInstance = getAuth(app);
        const dbInstance = getFirestore(app);
        setAuth(authInstance);
        setDb(dbInstance);

        const unsubscribe = onAuthStateChanged(authInstance, async (user) => {
            if (user) { setUserId(user.uid); } 
            else {
                try {
                    if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) {
                        await signInWithCustomToken(authInstance, __initial_auth_token);
                    } else { await signInAnonymously(authInstance); }
                } catch (error) { console.error("Error signing in:", error); }
            }
            setLoading(false);
        });
        return () => { 
            unsubscribe(); 
            document.head.removeChild(cssLink);
            document.body.removeChild(papaScript);
            document.body.removeChild(leafletScript);
        };
    }, []);

    useEffect(() => {
        if (db && userId) {
            const dataCollection = (collectionName) => collection(db, `artifacts/${appId}/public/data/${collectionName}`);
            const unsubSites = onSnapshot(query(dataCollection('sites')), (snapshot) => setSites(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }))));
            const unsubUsers = onSnapshot(query(dataCollection('users')), (snapshot) => setUsers(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }))));
            return () => { unsubSites(); unsubUsers(); };
        }
    }, [db, userId, appId]);

    useEffect(() => {
        if (editingSite) { setCurrentEditingSite({...editingSite}); } 
        else { setCurrentEditingSite(null); }
    }, [editingSite]);

    const { filteredSites, paginatedSites, totalPages } = useMemo(() => {
        const filtered = sites
            .filter(site => { // Do not filter out archived sites here
                const term = searchTerm.toLowerCase();
                const nameMatch = site.name?.toLowerCase().includes(term);
                const enidMatch = site.enid?.toLowerCase().includes(term);
                const statusMatch = statusFilter ? site.status === statusFilter : true;
                return (nameMatch || enidMatch) && statusMatch;
            });

        const total = Math.ceil(filtered.length / ITEMS_PER_PAGE);
        const start = (currentPage - 1) * ITEMS_PER_PAGE;
        const end = start + ITEMS_PER_PAGE;
        
        return { filteredSites: filtered, paginatedSites: filtered.slice(start, end), totalPages: total > 0 ? total : 1 };
    }, [sites, searchTerm, statusFilter, currentPage]);

    useEffect(() => { setCurrentPage(1); }, [searchTerm, statusFilter]);

    const handleUpdateScenario = (updatedScenario) => {
        setScenarios(scenarios.map(s => s.id === updatedScenario.id ? updatedScenario : s));
    };

    const handleProcessMassUploadCSV = (file, setMessage, setUploading, onComplete) => {
        if (!file || !db || typeof Papa === 'undefined') return;
        setUploading(true);
        setMessage('Parsing CSV file...');
        Papa.parse(file, {
            header: true, skipEmptyLines: true,
            complete: async (results) => {
                setMessage(`Found ${results.data.length} records. Uploading...`);
                const batch = writeBatch(db);
                results.data.forEach((row) => {
                    const siteRef = doc(collection(db, `artifacts/${appId}/public/data/sites`));
                    batch.set(siteRef, {
                        ...row, reportUploaded: false, completed: false, archived: false, imageryReceived: false,
                        siteNotes: '', accessIssues: '', projectSupportNotes: '', assignedBy: userId, lastModified: serverTimestamp()
                    });
                });
                try {
                    await batch.commit();
                    setMessage(`Successfully uploaded ${results.data.length} sites!`);
                    setTimeout(onComplete, 2000);
                } catch (error) { setMessage(`Error: ${error.message}`); }
                finally { setUploading(false); }
            },
            error: (error) => { setMessage(`Error: ${error.message}`); setUploading(false); }
        });
    };
    
    const handleProcessAssessorCSV = (file, setMessage, setUploading, onComplete) => {
        if (!file || !db || typeof Papa === 'undefined') return;
        setUploading(true);
        setMessage('Parsing CSV file...');
        Papa.parse(file, {
            header: true, skipEmptyLines: true,
            complete: async (results) => {
                setMessage(`Found ${results.data.length} records. Updating...`);
                const batch = writeBatch(db);
                results.data.forEach((row) => {
                    if (row.site_id) { // Ensure there's an ID to update
                        const siteRef = doc(db, `artifacts/${appId}/public/data/sites`, row.site_id);
                        const { site_id, ...dataToUpdate } = row;
                        batch.update(siteRef, {...dataToUpdate, lastModified: serverTimestamp()});
                    }
                });
                try {
                    await batch.commit();
                    setMessage(`Successfully updated ${results.data.length} sites!`);
                    setTimeout(onComplete, 2000);
                } catch (error) { setMessage(`Error: ${error.message}`); }
                finally { setUploading(false); }
            },
            error: (error) => { setMessage(`Error: ${error.message}`); setUploading(false); }
        });
    };
    
    const checkCompetency = (siteData) => {
        if (!siteData.assignedTo) return true; // No one assigned, so it's valid
        const scenario = scenarios.find(s => s.name === siteData.scenario);
        const assessor = users.find(u => u.id === siteData.assignedTo);
        if (!scenario || !assessor) return true; // Data missing, allow for now
        
        const requiredLevel = COMPETENCE_MAP[scenario.minCompetence];
        const assessorLevel = COMPETENCE_MAP[assessor.competenceLevel];
        
        if (assessorLevel < requiredLevel) {
            setCompetencyErrorModalOpen(true);
            return false;
        }
        return true;
    };

    const handleAddSite = async () => {
        if (!checkCompetency(newSite)) return;
        if (db) {
            try {
                await addDoc(collection(db, `artifacts/${appId}/public/data/sites`), { ...newSite, assignedBy: userId, lastModified: serverTimestamp() });
                setAddSiteModalOpen(false);
                setNewSite({
                    name: '', enid: '', region: '', substationType: SUBSTATION_TYPES[0], status: STATUSES[0],
                    scenario: SCENARIOS[0], assignedTo: '', assessmentDate: '', reportUploaded: false,
                    completed: false, postcode: '', longitude: '', latitude: '',
                    imageryReceived: false, siteNotes: '', accessIssues: '', projectSupportNotes: '', archived: false
                });
            } catch (error) { console.error("Error adding site: ", error); }
        }
    };
    
    const handleAddAssessor = async (newAssessor) => {
        if (db && newAssessor.name) {
            try { await addDoc(collection(db, `artifacts/${appId}/public/data/users`), newAssessor); } 
            catch (error) { console.error("Error adding assessor:", error); }
        }
    };
    
    const handleUpdateAssessor = async (assessorToUpdate) => {
        if (db && assessorToUpdate.id) {
            const { id, ...data } = assessorToUpdate;
            await updateDoc(doc(db, `artifacts/${appId}/public/data/users`, id), data);
        }
    };

    const handleDeleteAssessor = async (assessorId) => {
        if(db) {
            try { await deleteDoc(doc(db, `artifacts/${appId}/public/data/users`, assessorId)); } 
            catch(error) { console.error("Error deleting assessor:", error); }
        }
    };

    const handleUpdateSite = async (siteToUpdate) => {
        if (!checkCompetency(siteToUpdate)) return;
        if (db && siteToUpdate && siteToUpdate.id) {
            const siteDocRef = doc(db, `artifacts/${appId}/public/data/sites`, siteToUpdate.id);
            try {
                const { id, ...dataToUpdate } = siteToUpdate;
                await updateDoc(siteDocRef, { ...dataToUpdate, lastModified: serverTimestamp() });
                setEditingSite(null);
                setMapEditingSite(null);
            } catch (error) { console.error("Error updating site: ", error); }
        }
    };

    const handleSelectSite = (siteId) => {
        const newSelection = new Set(selectedSites);
        if (newSelection.has(siteId)) { newSelection.delete(siteId); } 
        else { newSelection.add(siteId); }
        setSelectedSites(newSelection);
    };

    const handleSelectAll = (checked) => {
        if (checked) { setSelectedSites(new Set(filteredSites.map(site => site.id))); } 
        else { setSelectedSites(new Set()); }
    };

    const handleDeleteSelected = async () => {
        if (db && selectedSites.size > 0) {
            const batch = writeBatch(db);
            selectedSites.forEach(siteId => batch.delete(doc(db, `artifacts/${appId}/public/data/sites`, siteId)));
            try { await batch.commit(); setSelectedSites(new Set()); } 
            catch (error) { console.error("Error deleting selected sites:", error); }
        }
    };
    
    const handleToggleSiteStatus = async (siteId, field, value) => {
        if(db) {
            const siteDocRef = doc(db, `artifacts/${appId}/public/data/sites`, siteId);
            try { await updateDoc(siteDocRef, { [field]: value, lastModified: serverTimestamp() }); } 
            catch (error) { console.error(`Error updating site ${field}:`, error); }
        }
    };

    const handlePageChange = (page) => {
        if (page >= 1 && page <= totalPages) { setCurrentPage(page); }
    };

    const downloadCSV = (csvContent, fileName) => {
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement("a");
        const url = URL.createObjectURL(blob);
        link.setAttribute("href", url);
        link.setAttribute("download", fileName);
        link.style.visibility = 'hidden';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };
    
    const handleGenerateCSV = () => {
        const headers = ["name", "enid", "region", "substationType", "status", "scenario", "postcode", "longitude", "latitude", "assessmentDate", "assignedTo"];
        downloadCSV(headers.join(","), "site_upload_template.csv");
    };
    
    const getSortedAssignedSites = (assessorId) => {
        const assessor = users.find(u => u.id === assessorId);
        if (!assessor || !assessor.latitude || !assessor.longitude) return [];

        const assigned = sites.filter(s => s.assignedTo === assessorId && s.status === 'Assigned' && s.latitude && s.longitude);

        const haversineDistance = (coords1, coords2) => {
            const toRad = (x) => x * Math.PI / 180;
            const R = 6371; // Earth radius in km
            const dLat = toRad(coords2.lat - coords1.lat);
            const dLon = toRad(coords2.lon - coords1.lon);
            const lat1 = toRad(coords1.lat);
            const lat2 = toRad(coords2.lat);

            const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.sin(dLon / 2) * Math.sin(dLon / 2) * Math.cos(lat1) * Math.cos(lat2); 
            const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)); 
            return R * c;
        };

        return assigned
            .map(site => ({
                ...site,
                distance: haversineDistance(
                    { lat: parseFloat(assessor.latitude), lon: parseFloat(assessor.longitude) },
                    { lat: parseFloat(site.latitude), lon: parseFloat(site.longitude) }
                )
            }))
            .sort((a, b) => b.distance - a.distance); // Sort descending
    };

    const handleExportAssignedSites = (assessorId) => {
        const sortedSites = getSortedAssignedSites(assessorId);
        const headers = ['site_id', 'Site Name', 'ENID', 'Status', 'Assessment Date', 'Site Notes'];
        let csvRows = [`# Valid Statuses: ${STATUSES.join(', ')}`, headers.join(',')];
        
        const data = sortedSites.map(site => ({
            'site_id': site.id, 'Site Name': site.name || '', 'ENID': site.enid || '',
            'Status': site.status || '', 'Assessment Date': site.assessmentDate || '', 'Site Notes': site.siteNotes || ''
        }));
        csvRows.push(...data.map(row => headers.map(header => JSON.stringify(row[header], (k, v) => v ?? '')).join(',')));
        const assessor = users.find(u => u.id === assessorId);
        downloadCSV(csvRows.join('\n'), `assigned_sites_${assessor?.name.replace(' ', '_')}.csv`);
    };
    
    const handleGenerateRoute = (assessorId) => {
        const assessor = users.find(u => u.id === assessorId);
        if (!assessor || !assessor.latitude || !assessor.longitude) {
            alert("Assessor location is not set.");
            return;
        }
        
        const sortedSites = getSortedAssignedSites(assessorId);
        if (sortedSites.length === 0) {
            alert("No assigned sites with coordinates found for this assessor.");
            return;
        }

        const baseUrl = "https://www.google.com/maps/dir/?api=1";
        const origin = `&origin=${assessor.latitude},${assessor.longitude}`;
        const destination = `&destination=${assessor.latitude},${assessor.longitude}`;
        
        const waypoints = sortedSites
            .map(site => `${site.latitude},${site.longitude}`)
            .join('|');
            
        const url = `${baseUrl}${origin}${destination}${waypoints ? `&waypoints=${waypoints}` : ''}`;
        window.open(url, '_blank');
    };

    const handleExportSites = () => {
        const headers = ['Site Name', 'ENID', 'Region', 'Substation Type', 'Status', 'Scenario', 'Assigned To', 'Assessment Date', 'Report Uploaded', 'Completed', 'Postcode', 'Longitude', 'Latitude'];
        const data = filteredSites.map(site => ({
            'Site Name': site.name || '', 'ENID': site.enid || '', 'Region': site.region || '', 'Substation Type': site.substationType || '',
            'Status': site.status || '', 'Scenario': site.scenario || '', 'Assigned To': getUserNameById(site.assignedTo),
            'Assessment Date': site.assessmentDate || '', 'Report Uploaded': site.reportUploaded ? 'Yes' : 'No', 'Completed': site.completed ? 'Yes' : 'No',
            'Postcode': site.postcode || '', 'Longitude': site.longitude || '', 'Latitude': site.latitude || ''
        }));
        const csvRows = [headers.join(','), ...data.map(row => headers.map(header => JSON.stringify(row[header], (k, v) => v ?? '')).join(','))];
        downloadCSV(csvRows.join('\n'), 'sites_export.csv');
    };

    const handleExportAssessors = () => {
        const headers = ['Name', 'Location', 'SPEN Auth', 'Expiry', 'Competence Level'];
        const data = users.map(user => ({ 'Name': user.name, 'Location': user.location, 'SPEN Auth': user.spenAuthorisation, 'Expiry': user.spenAuthorisationExpiry, 'Competence Level': user.competenceLevel }));
        const csvRows = [headers.join(','), ...data.map(row => headers.map(header => JSON.stringify(row[header])).join(','))];
        downloadCSV(csvRows.join('\n'), 'assessors_export.csv');
    };

    const getUserNameById = (id) => users.find(u => u.id === id)?.name || 'N/A';
    
    const competentEngineers = useMemo(() => {
        const siteForCompetency = currentEditingSite || newSite;
        if (!siteForCompetency || !scenarios.length || !users.length) return users;
        const scenario = scenarios.find(s => s.name === siteForCompetency.scenario);
        if (!scenario) return users;
        const requiredLevel = COMPETENCE_MAP[scenario.minCompetence];
        return users.filter(user => (COMPETENCE_MAP[user.competenceLevel] ?? 0) >= requiredLevel);
    }, [currentEditingSite, newSite, scenarios, users]);

    if (loading) {
        return <div className="flex justify-center items-center h-screen bg-gray-900 text-white">Loading...</div>;
    }

    return (
        <div className="bg-gray-900 text-white min-h-screen font-sans">
            <div className="container mx-auto p-4 md:p-8">
                <header className="text-center mb-10">
                    <h1 className="text-4xl md:text-5xl font-bold text-cyan-400">Substation Site Tracker</h1>
                    <p className="text-gray-400 mt-2">Manage sites, assessors, and assignments in real-time.</p>
                    {userId && <p className="text-xs text-gray-500 mt-2">Session ID: {userId}</p>}
                </header>

                <div className="mb-8 border-b border-gray-700">
                    <nav className="flex space-x-4">
                        <button onClick={() => setActiveTab('dashboard')} className={`py-2 px-4 font-semibold ${activeTab === 'dashboard' ? 'text-cyan-400 border-b-2 border-cyan-400' : 'text-gray-400'}`}>Dashboard</button>
                        <button onClick={() => setActiveTab('sites')} className={`py-2 px-4 font-semibold ${activeTab === 'sites' ? 'text-cyan-400 border-b-2 border-cyan-400' : 'text-gray-400'}`}>Sites</button>
                        <button onClick={() => setActiveTab('assessors')} className={`py-2 px-4 font-semibold ${activeTab === 'assessors' ? 'text-cyan-400 border-b-2 border-cyan-400' : 'text-gray-400'}`}>Assessors</button>
                        <button onClick={() => setActiveTab('scenarios')} className={`py-2 px-4 font-semibold ${activeTab === 'scenarios' ? 'text-cyan-400 border-b-2 border-cyan-400' : 'text-gray-400'}`}>Scenarios</button>
                    </nav>
                </div>

                <main>
                    {activeTab === 'dashboard' && <DashboardTab sites={sites} setMapEditingSite={setMapEditingSite} getUserNameById={getUserNameById} librariesLoaded={librariesLoaded} />}
                    {activeTab === 'sites' && <SitesTab 
                        filteredSites={filteredSites} paginatedSites={paginatedSites} users={users} scenarios={scenarios} setEditingSite={setEditingSite}
                        getUserNameById={getUserNameById} setAddSiteModalOpen={setAddSiteModalOpen} setMassUploadModalOpen={setMassUploadModalOpen}
                        selectedSites={selectedSites} handleSelectSite={handleSelectSite} handleSelectAll={handleSelectAll}
                        handleDeleteSelected={handleDeleteSelected} handleToggleSiteStatus={handleToggleSiteStatus} handleGenerateCSV={handleGenerateCSV}
                        handleExportSites={handleExportSites} searchTerm={searchTerm} setSearchTerm={setSearchTerm} statusFilter={statusFilter}
                        setStatusFilter={setStatusFilter} currentPage={currentPage} totalPages={totalPages} handlePageChange={handlePageChange}
                    />}
                    {activeTab === 'assessors' && <AssessorsTab users={users} sites={sites} handleAddAssessor={handleAddAssessor} handleUpdateAssessor={handleUpdateAssessor} handleDeleteAssessor={handleDeleteAssessor} handleExportAssignedSites={handleExportAssignedSites} handleProcessAssessorCSV={handleProcessAssessorCSV} handleGenerateRoute={handleGenerateRoute} />}
                    {activeTab === 'scenarios' && <ScenariosTab scenarios={scenarios} handleUpdateScenario={handleUpdateScenario} />}
                </main>
            </div>

            {mapEditingSite && (
                <MapEditPanel 
                    site={mapEditingSite} 
                    onClose={() => setMapEditingSite(null)}
                    onSave={handleUpdateSite}
                    users={users}
                    scenarios={scenarios}
                />
            )}

            <Modal isOpen={isAddSiteModalOpen} onClose={() => setAddSiteModalOpen(false)} title="Add New Site">
                 <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div><label className="block text-sm font-medium text-gray-300">Site Name</label><input placeholder="Site Name" value={newSite.name} onChange={e => setNewSite({...newSite, name: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1" /></div>
                    <div><label className="block text-sm font-medium text-gray-300">ENID</label><input placeholder="ENID" value={newSite.enid} onChange={e => setNewSite({...newSite, enid: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1" /></div>
                    <div><label className="block text-sm font-medium text-gray-300">Region</label><input placeholder="Region" value={newSite.region} onChange={e => setNewSite({...newSite, region: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1" /></div>
                    <div><label className="block text-sm font-medium text-gray-300">Substation Type</label><select value={newSite.substationType} onChange={e => setNewSite({...newSite, substationType: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1">{SUBSTATION_TYPES.map(t => <option key={t} value={t}>{t}</option>)}</select></div>
                    <div><label className="block text-sm font-medium text-gray-300">Status</label><select value={newSite.status} onChange={e => setNewSite({...newSite, status: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1">{STATUSES.map(s => <option key={s} value={s}>{s}</option>)}</select></div>
                    <div><label className="block text-sm font-medium text-gray-300">Scenario</label><select value={newSite.scenario} onChange={e => setNewSite({...newSite, scenario: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1">{SCENARIOS.map(s => <option key={s} value={s}>{s}</option>)}</select></div>
                    <div><label className="block text-sm font-medium text-gray-300">Assigned To</label><select value={newSite.assignedTo} onChange={e => setNewSite({...newSite, assignedTo: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1">
                         <option value="">Assign To...</option>
                         {users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select></div>
                    <div><label className="block text-sm font-medium text-gray-300">Assessment Date</label><input type="date" value={newSite.assessmentDate} onChange={e => setNewSite({...newSite, assessmentDate: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1" /></div>
                </div>
                <div className="mt-4 flex justify-end"><button onClick={handleAddSite} className="bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded">Add Site</button></div>
            </Modal>
            
            <Modal isOpen={isMassUploadModalOpen} onClose={() => {setMassUploadModalOpen(false); setUploadMessage(''); setUploadingFile(null);}}>
                <p className="text-gray-300">This feature allows you to upload a CSV file to add multiple sites at once.</p>
                <p className="text-gray-400 mt-2">Ensure your CSV has columns: name, enid, region, substationType, status, scenario, postcode, longitude, latitude.</p>
                <div className="mt-6">
                     <input type="file" accept=".csv" onChange={(e) => setUploadingFile(e.target.files[0])} className="w-full bg-gray-700 text-white p-3 rounded mb-4" />
                     <button onClick={() => handleProcessMassUploadCSV(uploadingFile, setUploadMessage, setIsUploading, () => {setMassUploadModalOpen(false); setUploadMessage(''); setUploadingFile(null);})} disabled={!uploadingFile || isUploading} className="w-full bg-cyan-600 hover:bg-cyan-700 text-white font-bold py-3 px-4 rounded disabled:bg-cyan-900 disabled:cursor-not-allowed">
                        {isUploading ? 'Uploading...' : 'Upload and Process CSV'}
                     </button>
                     {uploadMessage && <p className="mt-4 text-center text-gray-300">{uploadMessage}</p>}
                </div>
            </Modal>

            <Modal isOpen={!!editingSite} onClose={() => setEditingSite(null)} title={`Edit Site: ${currentEditingSite?.name}`}>
                {currentEditingSite && (
                    <div>
                        <h3 className="text-xl text-cyan-300 mb-2">Site Details</h3>
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
                            <div><label className="text-sm">Site Name</label><input value={currentEditingSite.name} onChange={e => setCurrentEditingSite({...currentEditingSite, name: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1" /></div>
                            <div><label className="text-sm">ENID</label><input value={currentEditingSite.enid} onChange={e => setCurrentEditingSite({...currentEditingSite, enid: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1" /></div>
                            <div><label className="text-sm">Region</label><input value={currentEditingSite.region} onChange={e => setCurrentEditingSite({...currentEditingSite, region: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1" /></div>
                            <div><label className="text-sm">Substation Type</label><select value={currentEditingSite.substationType} onChange={e => setCurrentEditingSite({...currentEditingSite, substationType: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1">{SUBSTATION_TYPES.map(t => <option key={t} value={t}>{t}</option>)}</select></div>
                            <div><label className="text-sm">Status</label><select value={currentEditingSite.status} onChange={e => setCurrentEditingSite({...currentEditingSite, status: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1">{STATUSES.map(s => <option key={s} value={s}>{s}</option>)}</select></div>
                            <div><label className="text-sm">Scenario</label><select value={currentEditingSite.scenario} onChange={e => setCurrentEditingSite({...currentEditingSite, scenario: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1">{SCENARIOS.map(s => <option key={s} value={s}>{s}</option>)}</select></div>
                            <div><label className="text-sm">Assigned To</label><select value={currentEditingSite.assignedTo} onChange={e => setCurrentEditingSite({...currentEditingSite, assignedTo: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1">
                                 <option value="">Assign To...</option>
                                 {users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                            </select></div>
                            <div><label className="text-sm">Assessment Date</label><input type="date" value={currentEditingSite.assessmentDate} onChange={e => setCurrentEditingSite({...currentEditingSite, assessmentDate: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1" /></div>
                            <div><label className="text-sm">Postcode</label><input value={currentEditingSite.postcode} onChange={e => setCurrentEditingSite({...currentEditingSite, postcode: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1" /></div>
                            <div><label className="text-sm">Longitude</label><input value={currentEditingSite.longitude} onChange={e => setCurrentEditingSite({...currentEditingSite, longitude: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1" /></div>
                            <div><label className="text-sm">Latitude</label><input value={currentEditingSite.latitude} onChange={e => setCurrentEditingSite({...currentEditingSite, latitude: e.target.value})} className="w-full bg-gray-700 p-2 rounded mt-1" /></div>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4 items-center">
                            <label className="flex items-center space-x-2"><input type="checkbox" checked={currentEditingSite.reportUploaded || false} onChange={e => setCurrentEditingSite({...currentEditingSite, reportUploaded: e.target.checked})} /><span>Report Uploaded</span></label>
                            <label className="flex items-center space-x-2"><input type="checkbox" checked={currentEditingSite.completed || false} onChange={e => setCurrentEditingSite({...currentEditingSite, completed: e.target.checked})} /><span>Completed</span></label>
                            <label className="flex items-center space-x-2"><input type="checkbox" checked={currentEditingSite.imageryReceived || false} onChange={e => setCurrentEditingSite({...currentEditingSite, imageryReceived: e.target.checked})} /><span>3D Imagery Received</span></label>
                            <label className="flex items-center space-x-2"><input type="checkbox" checked={currentEditingSite.archived || false} onChange={e => setCurrentEditingSite({...currentEditingSite, archived: e.target.checked})} /><span>Archived</span></label>
                        </div>
                        <h3 className="text-xl text-cyan-300 mt-6 mb-2">Notes</h3>
                        <div className="space-y-4">
                            <textarea placeholder="Site Notes" value={currentEditingSite.siteNotes || ''} onChange={e => setCurrentEditingSite({...currentEditingSite, siteNotes: e.target.value})} className="w-full bg-gray-700 p-2 rounded h-24"></textarea>
                            <textarea placeholder="Access Issues" value={currentEditingSite.accessIssues || ''} onChange={e => setCurrentEditingSite({...currentEditingSite, accessIssues: e.target.value})} className="w-full bg-gray-700 p-2 rounded h-24"></textarea>
                            <textarea placeholder="Project Support Notes" value={currentEditingSite.projectSupportNotes || ''} onChange={e => setCurrentEditingSite({...currentEditingSite, projectSupportNotes: e.target.value})} className="w-full bg-gray-700 p-2 rounded h-24"></textarea>
                        </div>
                        <div className="mt-6 flex justify-end"><button onClick={() => handleUpdateSite(currentEditingSite)} className="bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded">Save Changes</button></div>
                    </div>
                )}
            </Modal>
            
            <Modal isOpen={isCompetencyErrorModalOpen} onClose={() => setCompetencyErrorModalOpen(false)} title="Assignment Error">
                <div>
                    <p className="text-gray-300">This assessor does not meet the minimum competence level required for the selected scenario.</p>
                    <div className="mt-6 flex justify-end">
                        <button onClick={() => setCompetencyErrorModalOpen(false)} className="bg-cyan-600 hover:bg-cyan-700 text-white font-bold py-2 px-4 rounded">OK</button>
                    </div>
                </div>
            </Modal>
        </div>
    );
};

export default App;
