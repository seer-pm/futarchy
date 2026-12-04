import { useState } from 'react';
import { SectionHeader, Segmented } from '@seer-pm/ui-kit';
import CategoricalHistoryChart from '../CategoricalHistoryChart';
import { useOnChainTwap } from '../showcase/useOnChainTwap';
import AnswersReadout from './AnswersReadout';

/**
 * The read of a categorical proposal: its answers (AnswersReadout), then
 * the futures of every answer, the token's price if it wins or its chance.
 */
export default function CategoricalRead({ config, summary, categorical, selectedKey, onSelect }) {
    const p = summary.proposal;
    const { pools, resolution, proposal } = categorical;
    const token = config?.BASE_TOKENS_CONFIG?.company?.symbol || proposal?.invalid.company.name?.replace(/^INVALID_/, '') || p.token;
    const currency = config?.BASE_TOKENS_CONFIG?.currency?.symbol || proposal?.invalid.currency.name?.replace(/^INVALID_/, '') || p.currency;
    const twap = useOnChainTwap(p.chainId, p.twapWindow, (pools || []).map(row => ({
        key: row.key, pool: row.conditional, companyTokenAddress: row.company?.address || null, invert: null,
    })));
    const [metric, setMetric] = useState('price');

    return (
        <>
            <AnswersReadout
                pools={pools}
                resolution={resolution}
                token={token}
                currency={currency}
                twap={twap}
                selectedKey={selectedKey}
                onSelect={onSelect}
            />
            <section aria-labelledby="pp-futures" className="mt-12">
                <SectionHeader
                    id="pp-futures"
                    title={`${pools?.length || 'Several'} futures`}
                    aside={(
                        <Segmented
                            label="Chart"
                            value={metric}
                            onChange={setMetric}
                            options={[{ value: 'price', label: `${token} price` }, { value: 'chance', label: 'Chance' }]}
                        />
                    )}
                />
                <div className="rounded-panel bg-surface p-3 md:p-4">
                    <CategoricalHistoryChart pools={pools} chainId={p.chainId} metric={metric} selectedKey={selectedKey} height={320} />
                    <p className="mt-2 text-caption text-fg-2">
                        {metric === 'price' ? `${currency} per ${token} if each answer wins, held between trades.` : 'The chance the prediction pools give each answer.'}
                    </p>
                </div>
            </section>
        </>
    );
}
