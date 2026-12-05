import Head from "next/head";
import AllProposalsPage from "../components/futarchyFi/allProposals/AllProposalsPage";

export default function Proposals() {
  return (
    <>
      <Head>
        <title>Proposals · Futarchy by Seer</title>
      </Head>
      <AllProposalsPage />
    </>
  );
}

export async function getStaticProps() {
  return {
    props: {},
  };
}
