import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { Button } from '@seer-pm/ui-kit';
import { DEFAULT_AGGREGATOR } from '../../../config/subgraphEndpoints';

// Loaded on first open, so the home never ships them to regular visitors
const DynamicShareCard = dynamic(() => import('../../dynamicImageFolder/DynamicShareCard'), { ssr: false });
const CreateProposalModal = dynamic(() => import('../../debug/CreateProposalModal'), { ssr: false });
const OrganizationManagerModal = dynamic(() => import('../../debug/OrganizationManagerModal'), { ssr: false });

/**
 * Developer tools on the home, behind ?debugMode=true (the caller checks
 * DEBUG_MODE): the share card, proposal creation and the aggregator's
 * manager, for ?useAggregator=<address> or the default aggregator.
 */
export default function HomeDebugTools() {
    const [params, setParams] = useState(null);
    const [open, setOpen] = useState(null);

    useEffect(() => {
        setParams(new URLSearchParams(window.location.search));
    }, []);

    if (params?.get('debugMode') !== 'true') return null;
    const close = () => setOpen(null);

    return (
        <>
            <div role="toolbar" aria-label="Debug tools" className="fixed right-4 bottom-4 z-50 flex flex-wrap justify-end gap-2">
                <Button small variant="neutral" className="shadow-elev-1" onClick={() => setOpen('share')}>Share card</Button>
                <Button small variant="neutral" className="shadow-elev-1" onClick={() => setOpen('aggregator')}>Manage aggregator</Button>
                <Button small variant="primary" className="shadow-elev-1" onClick={() => setOpen('proposal')}>Create proposal</Button>
            </div>
            {open === 'share' && <DynamicShareCard isOpen onClose={close} />}
            {open === 'proposal' && <CreateProposalModal isOpen onClose={close} />}
            {open === 'aggregator' && (
                <OrganizationManagerModal isOpen onClose={close} mode="aggregator" entityId={params.get('useAggregator') || DEFAULT_AGGREGATOR} />
            )}
        </>
    );
}
